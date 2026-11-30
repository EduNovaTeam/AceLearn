/** 两阶段模型输出的归一化与确定性合并规则（模型只给建议，落库由这里裁决）。 */
import { AUTOMATIC_DURABLE_FACT_TYPES, PROFILE_FACT_CATALOG, ownEntry } from './catalog';
import { sessionProfileUserId } from './namespaces';
import type { SessionLearningSource } from './phase1';
import {
  clamp, detectSensitivity, estimateTextTokens, normalizeFactClaim, normalizeList,
  parseUtc, redactPayloadValue, redactUntrustedText, stripCodeFence,
} from './text';

export interface StageOneCandidate {
  candidate_id: string; scope: string; fact_type: string; claim: string;
  structured_payload: Record<string, unknown>; confidence: number; sensitivity: string;
  source_event_ids: string[]; source_session_id: string; valid_until: string | null;
  course_profile_id: string | null;
}

export interface StageOneOutput { candidates: StageOneCandidate[]; session_summary: string; source_outcome: string }

function parseJsonObject(raw: unknown, label: string): Record<string, unknown> {
  let value = raw;
  if (typeof value === 'string') value = JSON.parse(stripCodeFence(value)) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be a JSON object.`);
  return value as Record<string, unknown>;
}

export function normalizeStageOneOutput(raw: unknown, source: SessionLearningSource): StageOneOutput {
  const parsed = parseJsonObject(raw, 'Phase-1 output');
  const evidenceIds = new Set(source.evidence_ids);
  const sourceSessionId = String(source.source_session_id);
  const rawCandidates = Array.isArray(parsed['candidates']) ? parsed['candidates'] : [];
  const candidates: StageOneCandidate[] = [];
  for (const [index, item] of rawCandidates.slice(0, 24).entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const factType = String(entry['fact_type'] ?? '').trim();
    const claim = redactUntrustedText(entry['claim'], 800).trim();
    const scope = String(entry['scope'] ?? '').trim().toLowerCase();
    const confidence = clamp(Number(entry['confidence'] ?? 0) || 0);
    const sensitivity = String(entry['sensitivity'] ?? 'low').toLowerCase();
    const refs = [...new Set(normalizeList(entry['source_event_ids']))].sort();
    const rawPayload = entry['structured_payload'] && typeof entry['structured_payload'] === 'object'
      && !Array.isArray(entry['structured_payload']) ? entry['structured_payload'] as Record<string, unknown> : {};
    const allowedPayloadKeys = new Set(ownEntry(PROFILE_FACT_CATALOG, factType)?.payloadKeys ?? []);
    const payload: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawPayload)) {
      if (allowedPayloadKeys.has(String(key))) payload[String(key)] = redactPayloadValue(value);
    }
    const rawValidUntil = entry['valid_until'];
    const parsedValidUntil = rawValidUntil === null || rawValidUntil === undefined ? null : parseUtc(rawValidUntil);
    if (!ownEntry(AUTOMATIC_DURABLE_FACT_TYPES, factType)
      || !['global', 'course', 'session'].includes(scope) || !claim
      || !['low', 'medium'].includes(sensitivity)
      || ['high', 'restricted'].includes(detectSensitivity(claim))
      || !refs.length || !refs.every(ref => evidenceIds.has(ref))
      || ['high', 'restricted'].includes(detectSensitivity(JSON.stringify(payload)))
      || (rawValidUntil !== null && rawValidUntil !== undefined && !parsedValidUntil)) continue;
    candidates.push({
      candidate_id: `session-${sourceSessionId}-candidate-${index + 1}`,
      scope, fact_type: factType, claim, structured_payload: payload, confidence, sensitivity,
      source_event_ids: refs, source_session_id: sourceSessionId,
      valid_until: parsedValidUntil ? parsedValidUntil.toISOString().replace(/\.\d{3}Z$/, 'Z') : null,
      course_profile_id: source.course_profile_id ?? null,
    });
  }
  let sourceOutcome = String(parsed['source_outcome'] ?? 'uncertain').toLowerCase();
  if (!['success', 'partial', 'uncertain', 'fail'].includes(sourceOutcome)) sourceOutcome = 'uncertain';
  return {
    candidates,
    session_summary: redactUntrustedText(parsed['session_summary'], 2500).trim(),
    source_outcome: sourceOutcome,
  };
}

export interface ConsolidationDecision {
  candidate_id: string; action: string; target_fact_ids: string[]; reason: string;
  confidence: number; conflict_group_id: string | null;
}
export interface ConsolidationOutput { decisions: ConsolidationDecision[]; memory_summary: string }

export function normalizeConsolidationOutput(raw: unknown, candidates: ReadonlyArray<Record<string, unknown>>): ConsolidationOutput {
  const parsed = parseJsonObject(raw, 'Phase-2 output');
  const candidateIds = new Set(candidates.map(candidate => String(candidate['candidate_id'] ?? '')));
  const decisions: ConsolidationDecision[] = [];
  const rawDecisions = Array.isArray(parsed['decisions']) ? parsed['decisions'] : [];
  for (const item of rawDecisions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const candidateId = String(entry['candidate_id'] ?? '');
    const action = String(entry['action'] ?? '').toLowerCase();
    if (!candidateIds.has(candidateId)) continue;
    if (!['add', 'merge', 'replace', 'deprecate', 'conflict', 'skip'].includes(action)) continue;
    decisions.push({
      candidate_id: candidateId, action,
      target_fact_ids: [...new Set(normalizeList(entry['target_fact_ids']))].sort(),
      reason: String(entry['reason'] ?? '').slice(0, 240),
      confidence: clamp(Number(entry['confidence'] ?? 0) || 0),
      conflict_group_id: String(entry['conflict_group_id'] ?? '') || null,
    });
  }
  return { decisions, memory_summary: String(parsed['memory_summary'] ?? '').trim() };
}

export interface PlannedOperation {
  action: string; candidate: Record<string, unknown>; target_profile_id: string;
  target_fact_ids: string[]; conflict_group_id?: string | null; reason: string;
}

const EXPLICIT_DENIAL_RE = /(?:不再|不要|不需要|停止|取消|拒绝|no\s+longer|do\s+not|don't|stop)/i;

export function planConsolidation(input: {
  rootUserId: string;
  candidates: ReadonlyArray<Record<string, unknown>>;
  existingFacts: Record<string, Array<Record<string, unknown>>>;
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
    const scope = String(candidate['scope'] ?? 'global').toLowerCase();
    const sourceSessionId = candidate['source_session_id'];
    let target: string;
    if (scope === 'global') target = input.rootUserId;
    else if (scope === 'session') target = sessionProfileUserId(input.rootUserId, String(sourceSessionId ?? ''));
    else target = String(candidate['course_profile_id'] || sessionProfileUserId(input.rootUserId, String(sourceSessionId ?? '')));
    visitedTargets.add(target);
    const facts = (input.existingFacts[target] ?? []).filter(fact => fact['status'] !== 'deleted');
    const advice = decisionMap.get(candidateId);
    const advisedTargetIds = normalizeList(advice?.target_fact_ids ?? []).filter(factId => facts.some(fact => String(fact['id']) === factId));
    const explicitDenial = EXPLICIT_DENIAL_RE.test(String(candidate['claim'] ?? ''));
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
  const plannedTargetIds = new Set(operations.flatMap(operation => normalizeList(operation.target_fact_ids)));
  for (const target of visitedTargets) {
    for (const fact of input.existingFacts[target] ?? []) {
      if (fact['status'] !== 'active') continue;
      const factId = String(fact['id'] ?? '');
      if (plannedTargetIds.has(factId)) continue;
      if (fact['slot_key'] && !fact['memory_pipeline_managed']) continue;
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
