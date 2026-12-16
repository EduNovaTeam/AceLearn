/** 两阶段模型输出的归一化与确定性合并规则（模型只给建议，落库由这里裁决）。 */
import { z } from 'zod';
import {
  AUTOMATIC_DURABLE_FACT_TYPES, FACT_SIMILARITY_THRESHOLD, PROFILE_FACT_CATALOG, ownEntry, slotKeyForFact,
} from './catalog';
import { sessionProfileUserId } from './namespaces';
import type { SessionLearningSource } from './phase1';
import {
  claimSimilarity, clamp, detectSensitivity, estimateTextTokens, hasContrastingTerms, languageClaimIsNegated,
  normalizeFactClaim, normalizeList, parseUtc, redactPayloadValue, redactUntrustedText, semanticCanonicalKey,
} from './text';

export interface StageOneCandidate {
  candidate_id: string; scope: string; fact_type: string; claim: string;
  structured_payload: Record<string, unknown>; confidence: number; sensitivity: string;
  source_event_ids: string[]; source_session_id: string; valid_until: string | null;
  course_profile_id: string | null;
}

export interface StageOneOutput { candidates: StageOneCandidate[]; session_summary: string; source_outcome: string }

const confidenceSchema = z.number().min(0).max(1);
const idSchema = z.string().min(1);
const stageOneSchema = z.strictObject({
  session_summary: z.string(), source_outcome: z.enum(['success', 'partial', 'uncertain', 'fail']),
  candidates: z.array(z.unknown()).max(24),
});
const candidateSchema = z.object({
  scope: z.enum(['global', 'course', 'session']), fact_type: z.string(), claim: z.string(),
  structured_payload: z.record(z.string(), z.unknown()), confidence: confidenceSchema,
  sensitivity: z.enum(['low', 'medium']), source_event_ids: z.array(idSchema).min(1),
  source_session_id: idSchema, valid_until: z.string().min(1).nullable(),
});

export function normalizeStageOneOutput(raw: unknown, source: SessionLearningSource): StageOneOutput {
  const result = stageOneSchema.safeParse(typeof raw === 'string' ? JSON.parse(raw) : raw);
  if (!result.success || result.data.source_outcome === 'fail') throw new Error('Invalid or failed Phase-1 output.');
  const parsed = result.data;
  const evidenceIds = new Set(source.evidence_ids);
  const candidates: StageOneCandidate[] = [];
  for (const [index, item] of parsed.candidates.entries()) {
    const candidate = candidateSchema.safeParse(item);
    if (!candidate.success) continue;
    const entry = candidate.data;
    const factType = entry.fact_type;
    const claim = redactUntrustedText(entry.claim, 800).trim();
    const validUntil = parseUtc(entry.valid_until);
    if (!ownEntry(AUTOMATIC_DURABLE_FACT_TYPES, factType) || !claim
      || entry.source_session_id !== source.source_session_id
      || !entry.source_event_ids.every(ref => evidenceIds.has(ref))
      || detectSensitivity(claim) !== 'low' || (entry.valid_until !== null && !validUntil)) continue;
    const allowedKeys = ownEntry(PROFILE_FACT_CATALOG, factType)?.payloadKeys ?? [];
    const payload: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry.structured_payload)) {
      if (allowedKeys.includes(key)) payload[key] = redactPayloadValue(value);
    }
    if (detectSensitivity(JSON.stringify(payload)) !== 'low') continue;
    candidates.push({
      candidate_id: `session-${source.source_session_id}-candidate-${index + 1}`,
      scope: entry.scope, fact_type: factType, claim, structured_payload: payload,
      confidence: entry.confidence, sensitivity: entry.sensitivity,
      source_event_ids: [...new Set(entry.source_event_ids)].sort(), source_session_id: source.source_session_id,
      valid_until: validUntil ? validUntil.toISOString().replace(/\.\d{3}Z$/, 'Z') : null,
      course_profile_id: source.course_profile_id,
    });
  }
  // 只有模型明确返回空数组，才允许用空结果撤回此前的提取产物。
  if (parsed.candidates.length && !candidates.length) throw new Error('Phase-1 output contains no valid candidates.');
  return {
    candidates, session_summary: redactUntrustedText(parsed.session_summary, 2500).trim(),
    source_outcome: parsed.source_outcome,
  };
}

export interface ConsolidationDecision {
  candidate_id: string; action: string; target_fact_ids: string[]; reason: string;
  confidence: number; conflict_group_id: string | null;
}
export interface ConsolidationOutput { decisions: ConsolidationDecision[]; memory_summary: string }

type ExistingFacts = Record<string, Array<Record<string, unknown>>>;
const consolidationSchema = z.strictObject({
  memory_summary: z.string(),
  decisions: z.array(z.object({
    candidate_id: idSchema, action: z.enum(['add', 'merge', 'replace', 'deprecate', 'conflict', 'skip']),
    target_fact_ids: z.array(idSchema), reason: z.string(), confidence: confidenceSchema,
    conflict_group_id: idSchema.nullable(),
  })),
});

export function normalizeConsolidationOutput(
  raw: unknown, candidates: ReadonlyArray<Record<string, unknown>>,
  context: { rootUserId: string; existingFacts: ExistingFacts },
): ConsolidationOutput {
  const result = consolidationSchema.safeParse(typeof raw === 'string' ? JSON.parse(raw) : raw);
  if (!result.success || result.data.decisions.length !== candidates.length) throw new Error('Invalid or incomplete Phase-2 output.');
  const remaining = new Map(candidates.map(candidate => [String(candidate['candidate_id']), candidate]));
  for (const decision of result.data.decisions) {
    const candidate = remaining.get(decision.candidate_id);
    if (!candidate) throw new Error('Unknown or repeated Phase-2 candidate.');
    remaining.delete(decision.candidate_id);
    const facts = context.existingFacts[targetProfileId(context.rootUserId, candidate)] ?? [];
    const ids = decision.target_fact_ids;
    if ((decision.action === 'merge' && ids.length !== 1)
      || (decision.action === 'add' && ids.length !== 0)
      || (['replace', 'deprecate', 'conflict'].includes(decision.action) && !ids.length)
      || new Set(ids).size !== ids.length || ids.some(id => !facts.some(fact => fact['id'] === id
        && (decision.action !== 'merge' || fact['fact_type'] === candidate['fact_type'])))) {
      throw new Error('Invalid or out-of-scope Phase-2 target.');
    }
    decision.reason = decision.reason.slice(0, 240);
  }
  return { decisions: result.data.decisions, memory_summary: result.data.memory_summary.trim() };
}

/** 用户停用和人工/工具管理的槽不能由后台整理恢复、改写或撤销。 */
export function isProtectedProfileFact(fact: {
  user_disabled?: unknown; memory_pipeline_managed?: unknown; slot_key?: unknown; status?: unknown;
}): boolean {
  return Boolean(fact.user_disabled) || fact.status === 'deleted'
    || Boolean(fact.slot_key && fact.memory_pipeline_managed === 0);
}

export function sameProfileClaim(factType: string, current: string, incoming: string): boolean {
  if (factType === 'language_preference' && languageClaimIsNegated(incoming)) return false;
  if (normalizeFactClaim(current) === normalizeFactClaim(incoming)) return true;
  if (hasContrastingTerms(current, incoming)) return false;
  if (claimSimilarity(current, incoming) >= FACT_SIMILARITY_THRESHOLD) return true;
  const key = semanticCanonicalKey(factType, incoming);
  return key !== null && semanticCanonicalKey(factType, current) === key;
}

/** 已被替换的旧来源重新入选时，只有实际更新过的证据才能再修改同槽值。 */
function isSupersededSource(fact: Record<string, unknown>, candidate: Record<string, unknown>): boolean {
  const sourceTime = parseUtc(candidate['source_updated_at']);
  const factTime = parseUtc(fact['source_updated_at']);
  if (!sourceTime || !factTime || sourceTime >= factTime) return false;
  const sources = normalizeList(candidate['source_memory_output_ids']);
  if (!sources.length) return false;
  const historical = normalizeList(fact['source_memory_output_ids']);
  const active = normalizeList(fact['active_source_memory_output_ids']);
  return sources.every(id => historical.includes(id) && !active.includes(id));
}

export interface PlannedOperation {
  action: string; candidate: Record<string, unknown>; target_profile_id: string;
  target_fact_ids: string[]; conflict_group_id?: string | null; reason: string;
}

const EXPLICIT_DENIAL_RE = /(?:不再|不要|不需要|停止|取消|拒绝|no\s+longer|do\s+not|don't|stop)/i;

export function planConsolidation(input: {
  rootUserId: string;
  candidates: ReadonlyArray<Record<string, unknown>>;
  existingFacts: ExistingFacts;
  decisions: ReadonlyArray<ConsolidationDecision>;
  now?: Date; decayDays?: number; archiveDays?: number;
}): PlannedOperation[] {
  const now = input.now ?? new Date();
  const decayDays = input.decayDays ?? 180;
  const archiveDays = input.archiveDays ?? 365;
  const decisionMap = new Map<string, ConsolidationDecision>();
  for (const decision of input.decisions) if (decision.candidate_id) decisionMap.set(String(decision.candidate_id), decision);
  const operations: PlannedOperation[] = [];
  const visitedTargets = new Set<string>(Object.keys(input.existingFacts));
  for (const rawCandidate of input.candidates) {
    const candidate = { ...rawCandidate } as Record<string, unknown>;
    const candidateId = String(candidate['candidate_id'] ?? '');
    const target = targetProfileId(input.rootUserId, candidate);
    visitedTargets.add(target);
    const facts = (input.existingFacts[target] ?? []).filter(fact => fact['status'] !== 'deleted');
    const advice = decisionMap.get(candidateId);
    const advisedTargetIds = normalizeList(advice?.target_fact_ids ?? []).filter(factId => facts.some(fact => String(fact['id']) === factId));
    const type = String(candidate['fact_type'] ?? '');
    const claim = String(candidate['claim'] ?? '');
    const slot = slotKeyForFact(type);
    const protectedTarget = facts.some(fact => isProtectedProfileFact(fact) && (
      advisedTargetIds.includes(String(fact['id'])) || (slot && fact['slot_key'] === slot)
      || sameProfileClaim(type, String(fact['content'] ?? ''), claim)
    ));
    const superseded = slot && facts.some(fact => fact['slot_key'] === slot && isSupersededSource(fact, candidate));
    if (protectedTarget || superseded || advice?.action === 'skip') {
      const reason = protectedTarget ? 'protected_profile_fact' : superseded ? 'superseded_source' : advice?.reason ?? '';
      operations.push({ action: 'skip', candidate, target_profile_id: target, target_fact_ids: [], reason });
      continue;
    }
    const explicitDenial = EXPLICIT_DENIAL_RE.test(claim);
    const sameTypeIds = facts.filter(fact => fact['fact_type'] === candidate['fact_type']).map(fact => String(fact['id']));
    if (explicitDenial && (advisedTargetIds.length || sameTypeIds.length === 1)) {
      operations.push({ action: 'deprecate', candidate, target_profile_id: target, target_fact_ids: advisedTargetIds.length ? advisedTargetIds : sameTypeIds, reason: 'explicit_user_denial' });
      continue;
    }
    const exact = facts.filter(fact => fact['fact_type'] === candidate['fact_type']
      && normalizeFactClaim(fact['content']) === normalizeFactClaim(candidate['claim']));
    if (exact.length) {
      const preserveConflict = exact.some(fact => fact['status'] === 'conflicted');
      operations.push({
        action: preserveConflict ? 'conflict' : 'merge', candidate, target_profile_id: target,
        target_fact_ids: [String(exact[0]?.['id'] ?? '')],
        conflict_group_id: (exact[0]?.['conflict_group_id'] as string | null | undefined) ?? null,
        reason: preserveConflict ? 'exact_claim_merge_preserving_conflict' : 'exact_claim_merge',
      });
      continue;
    }
    let action = String(advice?.action ?? 'skip').toLowerCase();
    if (!['add', 'merge', 'replace', 'deprecate', 'conflict', 'skip'].includes(action)) action = 'skip';
    const confidence = clamp(Number(advice?.confidence ?? 0) || 0);
    const targetIds = advisedTargetIds;
    if (action === 'replace' && confidence < 0.72 && targetIds.length) action = 'conflict';
    if (action === 'merge' && !targetIds.length) action = 'add';
    if (['replace', 'deprecate', 'conflict'].includes(action) && !targetIds.length) action = 'skip';
    operations.push({ action, candidate, target_profile_id: target, target_fact_ids: targetIds, conflict_group_id: advice?.conflict_group_id ?? null, reason: String(advice?.reason ?? 'model_consolidation').slice(0, 240) });
  }
  // 模型基于同一份快照作出所有决策。旧值的合并不能在同一行完成替换后再执行。
  const replaced = new Set(operations.filter(operation => operation.action === 'replace').flatMap(operation => operation.target_fact_ids));
  for (const operation of operations) {
    if (operation.action === 'merge' && operation.target_fact_ids.some(id => replaced.has(id))) {
      operation.action = 'skip';
      operation.target_fact_ids = [];
      operation.reason = 'target_replaced';
    }
  }
  const plannedTargetIds = new Set(operations.flatMap(operation => normalizeList(operation.target_fact_ids)));
  for (const target of visitedTargets) {
    for (const fact of input.existingFacts[target] ?? []) {
      if (fact['status'] !== 'active') continue;
      const factId = String(fact['id'] ?? '');
      if (plannedTargetIds.has(factId)) continue;
      if (isProtectedProfileFact(fact)) continue;
      const reference = parseUtc(fact['last_usage'] ?? fact['source_updated_at'] ?? fact['updated_at']);
      if (!reference) continue;
      const ageDays = (now.getTime() - reference.getTime()) / 86_400_000;
      if (ageDays >= archiveDays) operations.push({ action: 'archive', candidate: {}, target_profile_id: target, target_fact_ids: [factId], reason: 'long_unused_archive' });
      else if (ageDays >= decayDays) operations.push({ action: 'decay', candidate: {}, target_profile_id: target, target_fact_ids: [factId], reason: 'long_unused_confidence_decay' });
    }
  }
  return operations;
}

export function boundedSummary(text: string, candidates: ReadonlyArray<Record<string, unknown>>, tokenBudget: number): [string, number] {
  const budget = Math.max(0, Math.trunc(tokenBudget));
  if (budget === 0) return ['', 0];
  let value = redactUntrustedText(text, 20_000).trim();
  if (!value) {
    const lines = ['# 用户学习画像索引'];
    for (const candidate of candidates) lines.push(`- [${candidate['scope'] ?? 'global'}/${candidate['fact_type'] ?? ''}] ${candidate['claim'] ?? ''}`);
    value = lines.join('\n');
  }
  if (estimateTextTokens(value) <= budget) return [value, estimateTextTokens(value)];
  const kept: string[] = [];
  let used = 0;
  for (const line of value.split('\n')) {
    const lineTokens = estimateTextTokens(`${line}\n`);
    if (used + lineTokens > budget) continue;
    kept.push(line);
    used += lineTokens;
  }
  let bounded = kept.join('\n').trim();
  if (!bounded) {
    let low = 0, high = value.length;
    while (low < high) {
      const middle = Math.floor((low + high + 1) / 2);
      if (estimateTextTokens(value.slice(0, middle)) <= budget) low = middle; else high = middle - 1;
    }
    bounded = value.slice(0, low).replace(/\s+$/, '');
  }
  return [bounded, estimateTextTokens(bounded)];
}

export function collectCandidates(outputs: ReadonlyArray<{ id: string; source_session_id: string; course_profile_id: string | null; candidates_json: unknown[]; source_updated_at: string }>): Array<Record<string, unknown>> {
  const candidates: Array<Record<string, unknown>> = [];
  for (const output of outputs) {
    output.candidates_json.forEach((raw, index) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const candidate = { ...(raw as Record<string, unknown>) };
      candidate['candidate_id'] = String(candidate['candidate_id'] || `${output.id}:candidate:${index + 1}`);
      candidate['source_session_id'] = output.source_session_id;
      candidate['course_profile_id'] = output.course_profile_id;
      candidate['source_memory_output_ids'] = [String(output.id)];
      candidate['source_updated_at'] = output.source_updated_at;
      candidates.push(candidate);
    });
  }
  return candidates;
}

export function targetProfileId(rootUserId: string, candidate: Record<string, unknown>): string {
  const scope = String(candidate['scope'] ?? 'global');
  if (scope === 'global') return rootUserId;
  if (scope === 'course' && candidate['course_profile_id']) return String(candidate['course_profile_id']);
  return sessionProfileUserId(rootUserId, String(candidate['source_session_id'] ?? ''));
}
