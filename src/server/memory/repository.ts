/** 画像/记忆仓储：学习事件、记忆片段、画像事实（槽位状态机）、审计。 */
import { randomUUID } from 'node:crypto';
import type { Db } from '@/server/db';
import {
  AGENT_WRITABLE_PROFILE_FACT_TYPES,
  FACT_SIMILARITY_THRESHOLD,
  SLOT_INJECT_MIN_EFFECTIVE,
  effectiveConfidence,
  normalizeProfileFactStatus,
  normalizeProfileSensitivity,
  ownEntry,
  replaceConfidence,
  requireProfileFactType,
  slotKeyForFact,
  slotLabel,
} from './catalog';
import { isProtectedProfileFact, sameProfileClaim } from './consolidation';
import { isRootProfileNamespace } from './namespaces';
import {
  canonicalJson,
  claimSimilarity,
  clamp,
  estimateTextTokens,
  hasContrastingTerms,
  jsonDecode,
  jsonText,
  memoryChunkQueryTokens,
  normalizeFactClaim,
  normalizeList,
  parseUtc,
  selectRelevantMemoryChunks,
  semanticCanonicalKey,
  sha256Hex,
  uniqueSorted,
  utcNowMicros,
  utcNowSeconds,
} from './text';

export interface LearningEventRow {
  id: string;
  user_id: string;
  session_id: string | null;
  event_type: string;
  subject: string | null;
  concept_ids: string[];
  content: Record<string, unknown>;
  correctness: string | null;
  difficulty: number | null;
  error_type: string | null;
  source: string | null;
  source_message_id: string | null;
  created_at: string;
}

export interface FactRow {
  id: string;
  user_id: string;
  fact_type: string;
  content: string;
  structured_payload: Record<string, unknown>;
  confidence: number;
  sensitivity: string;
  source_event_ids: string[];
  provider_refs: unknown[];
  status: string;
  valid_from: string | null;
  valid_until: string | null;
  created_at: string;
  updated_at: string;
  usage_count: number;
  last_usage: string | null;
  source_updated_at: string | null;
  source_memory_output_ids: string[];
  active_source_memory_output_ids: string[];
  memory_pipeline_managed: number;
  user_disabled: number;
  injectable: number;
  conflict_group_id: string | null;
  slot_key: string | null;
  cross_slot_superseded_ids?: string[];
  _slot_outcome?: string;
}

export interface MemoryChunkRow {
  id: string;
  user_id: string;
  chunk_type: string;
  summary: string;
  raw_ref: Record<string, unknown>;
  tags: string[];
  source_event_ids: string[];
  created_at: string;
  updated_at: string;
}

export interface SessionMemoryOutputRow {
  id: string;
  user_id: string;
  source_session_id: string;
  course_profile_id: string | null;
  source_cursor: number;
  source_fingerprint: string;
  source_updated_at: string;
  candidates_json: unknown[];
  session_summary: string;
  source_outcome: string;
  outcome: string;
  generated_at: string;
  usage_count: number;
  last_usage: string | null;
  selected_for_phase2: number;
  selected_source_fingerprint: string | null;
}

export interface MemoryJobRow {
  kind: string;
  user_id: string;
  job_key: string;
  source_session_id: string | null;
  status: string;
  last_outcome: string | null;
  worker_id: string | null;
  ownership_token: string | null;
  started_at: string | null;
  finished_at: string | null;
  lease_expires_at: string | null;
  next_retry_at: string | null;
  retry_remaining: number;
  last_error: string | null;
  input_watermark: string | null;
  input_fingerprint: string | null;
  input_generation: number;
  claimed_input_generation: number | null;
  claimed_input_watermark: string | null;
  claimed_input_fingerprint: string | null;
  last_success_watermark: string | null;
  last_success_fingerprint: string | null;
  last_success_cursor: number;
  last_success_at: string | null;
  created_at: string;
  updated_at: string;
}

function str(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function decodeFact(row: Record<string, unknown>): FactRow {
  return {
    id: str(row['id']),
    user_id: str(row['user_id']),
    fact_type: str(row['fact_type']),
    content: str(row['content']),
    structured_payload: jsonDecode<Record<string, unknown>>(row['structured_payload'], {}),
    confidence: num(row['confidence'], 0.5),
    sensitivity: str(row['sensitivity']) || 'low',
    source_event_ids: normalizeList(jsonDecode<unknown>(row['source_event_ids'], [])),
    provider_refs: jsonDecode<unknown[]>(row['provider_refs'], []),
    status: str(row['status']) || 'active',
    valid_from: row['valid_from'] === null ? null : str(row['valid_from']),
    valid_until: row['valid_until'] === null ? null : str(row['valid_until']),
    created_at: str(row['created_at']),
    updated_at: str(row['updated_at']),
    usage_count: num(row['usage_count']),
    last_usage: row['last_usage'] === null ? null : str(row['last_usage']),
    source_updated_at: row['source_updated_at'] === null ? null : str(row['source_updated_at']),
    source_memory_output_ids: normalizeList(jsonDecode<unknown>(row['source_memory_output_ids'], [])),
    active_source_memory_output_ids: normalizeList(jsonDecode<unknown>(row['active_source_memory_output_ids'], [])),
    memory_pipeline_managed: num(row['memory_pipeline_managed']),
    user_disabled: num(row['user_disabled']),
    injectable: num(row['injectable'], 1),
    conflict_group_id: row['conflict_group_id'] === null ? null : str(row['conflict_group_id']),
    slot_key: row['slot_key'] === null ? null : str(row['slot_key']),
  };
}

function decodeChunk(row: Record<string, unknown>): MemoryChunkRow {
  return {
    id: str(row['id']),
    user_id: str(row['user_id']),
    chunk_type: str(row['chunk_type']),
    summary: str(row['summary']),
    raw_ref: jsonDecode<Record<string, unknown>>(row['raw_ref'], {}),
    tags: normalizeList(jsonDecode<unknown>(row['tags'], [])),
    source_event_ids: normalizeList(jsonDecode<unknown>(row['source_event_ids'], [])),
    created_at: str(row['created_at']),
    updated_at: str(row['updated_at']),
  };
}

export function decodeSessionOutput(row: Record<string, unknown>): SessionMemoryOutputRow {
  return {
    id: str(row['id']),
    user_id: str(row['user_id']),
    source_session_id: str(row['source_session_id']),
    course_profile_id: row['course_profile_id'] === null ? null : str(row['course_profile_id']),
    source_cursor: num(row['source_cursor']),
    source_fingerprint: str(row['source_fingerprint']),
    source_updated_at: str(row['source_updated_at']),
    candidates_json: jsonDecode<unknown[]>(row['candidates_json'], []),
    session_summary: str(row['session_summary']),
    source_outcome: str(row['source_outcome']),
    outcome: str(row['outcome']),
    generated_at: str(row['generated_at']),
    usage_count: num(row['usage_count']),
    last_usage: row['last_usage'] === null ? null : str(row['last_usage']),
    selected_for_phase2: num(row['selected_for_phase2']),
    selected_source_fingerprint: row['selected_source_fingerprint'] === null ? null : str(row['selected_source_fingerprint']),
  };
}

export function decodeJob(row: Record<string, unknown>): MemoryJobRow {
  const nullable = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
  return {
    kind: str(row['kind']),
    user_id: str(row['user_id']),
    job_key: str(row['job_key']),
    source_session_id: row['source_session_id'] === null ? null : str(row['source_session_id']),
    status: str(row['status']),
    last_outcome: nullable(row['last_outcome']),
    worker_id: nullable(row['worker_id']),
    ownership_token: nullable(row['ownership_token']),
    started_at: nullable(row['started_at']),
    finished_at: nullable(row['finished_at']),
    lease_expires_at: nullable(row['lease_expires_at']),
    next_retry_at: nullable(row['next_retry_at']),
    retry_remaining: num(row['retry_remaining']),
    last_error: nullable(row['last_error']),
    input_watermark: nullable(row['input_watermark']),
    input_fingerprint: nullable(row['input_fingerprint']),
    input_generation: num(row['input_generation']),
    claimed_input_generation: row['claimed_input_generation'] === null ? null : num(row['claimed_input_generation']),
    claimed_input_watermark: nullable(row['claimed_input_watermark']),
    claimed_input_fingerprint: nullable(row['claimed_input_fingerprint']),
    last_success_watermark: nullable(row['last_success_watermark']),
    last_success_fingerprint: nullable(row['last_success_fingerprint']),
    last_success_cursor: num(row['last_success_cursor']),
    last_success_at: nullable(row['last_success_at']),
    created_at: str(row['created_at']),
    updated_at: str(row['updated_at']),
  };
}

export function isActiveProfileFact(fact: FactRow): boolean {
  if (fact.user_disabled || !fact.injectable) return false;
  if (String(fact.status) !== 'active') return false;
  const validUntil = parseUtc(fact.valid_until);
  return !(validUntil && validUntil.getTime() < Date.now());
}

// ---------------------------------------------------------------------------
// 学习事件 / 审计
// ---------------------------------------------------------------------------
export interface InsertLearningEventInput {
  userId: string;
  sessionId: string;
  eventType: string;
  content: Record<string, unknown>;
  sourceMessageId: string | null;
  source?: string;
  correctness?: string;
  errorType?: string | null;
}

export function insertLearningEvent(db: Db, input: InsertLearningEventInput): LearningEventRow {
  const event: LearningEventRow = {
    id: randomUUID(),
    user_id: input.userId,
    session_id: input.sessionId,
    event_type: input.eventType,
    subject: 'unknown',
    concept_ids: [],
    content: input.content,
    correctness: input.correctness ?? 'not_applicable',
    difficulty: null,
    error_type: input.errorType ?? null,
    source: input.source ?? 'chat',
    source_message_id: input.sourceMessageId,
    created_at: utcNowSeconds(),
  };
  db.run(
    `INSERT INTO memory_learning_events
      (id, user_id, session_id, event_type, subject, concept_ids, content, correctness,
       difficulty, error_type, source, source_message_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [event.id, event.user_id, event.session_id, event.event_type, event.subject,
      jsonText(event.concept_ids), jsonText(event.content), event.correctness,
      event.difficulty, event.error_type, event.source, event.source_message_id, event.created_at],
  );
  return event;
}

export function listLearningEvents(db: Db, namespace: string, limit = 100): LearningEventRow[] {
  return db.all<Record<string, unknown>>(
    'SELECT * FROM memory_learning_events WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    [namespace, Math.max(1, Math.trunc(limit))],
  ).map(row => ({
    id: str(row['id']),
    user_id: str(row['user_id']),
    session_id: row['session_id'] === null ? null : str(row['session_id']),
    event_type: str(row['event_type']),
    subject: row['subject'] === null ? null : str(row['subject']),
    concept_ids: normalizeList(jsonDecode<unknown>(row['concept_ids'], [])),
    content: jsonDecode<Record<string, unknown>>(row['content'], {}),
    correctness: row['correctness'] === null ? null : str(row['correctness']),
    difficulty: row['difficulty'] === null ? null : num(row['difficulty']),
    error_type: row['error_type'] === null ? null : str(row['error_type']),
    source: row['source'] === null ? null : str(row['source']),
    source_message_id: row['source_message_id'] === null ? null : str(row['source_message_id']),
    created_at: str(row['created_at']),
  }));
}

export function insertAudit(
  db: Db,
  input: { userId: string; action: string; objectType: string; objectId: string | null; beforeState: unknown; afterState: unknown; now?: string },
): void {
  db.run(
    `INSERT INTO memory_audit_logs (id, user_id, action, object_type, object_id, before_state, after_state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [randomUUID(), input.userId, input.action, input.objectType, input.objectId,
      jsonText(input.beforeState ?? {}), jsonText(input.afterState ?? {}), input.now ?? utcNowSeconds()],
  );
}

// ---------------------------------------------------------------------------
// 画像事实
// ---------------------------------------------------------------------------
export function listProfileFacts(db: Db, namespace: string, includeDeleted = false): FactRow[] {
  const rows = includeDeleted
    ? db.all<Record<string, unknown>>('SELECT * FROM profile_facts WHERE user_id = ? ORDER BY updated_at DESC', [namespace])
    : db.all<Record<string, unknown>>("SELECT * FROM profile_facts WHERE user_id = ? AND status <> 'deleted' ORDER BY updated_at DESC", [namespace]);
  return rows.map(decodeFact);
}

export function listProfileFactNamespaces(db: Db, rootUserId: string): string[] {
  const root = String(rootUserId ?? '').split('-sess-')[0] ?? '';
  return db.all<{ user_id: string }>(
    'SELECT DISTINCT user_id FROM profile_facts WHERE user_id = ? OR user_id LIKE ? ORDER BY user_id',
    [root, `${root}-sess-%`],
  ).map(row => str(row.user_id));
}

export function listActiveProfileFactsByIds(db: Db, namespace: string, factIds: string[]): FactRow[] {
  const ids = factIds.filter(Boolean).map(String);
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM profile_facts WHERE user_id = ? AND id IN (${placeholders})`,
    [namespace, ...ids],
  );
  const byId = new Map(rows.map(decodeFact).filter(isActiveProfileFact).map(fact => [fact.id, fact]));
  return ids.map(id => byId.get(id)).filter((fact): fact is FactRow => Boolean(fact));
}

export function listActiveProfileFactIndexRows(db: Db, namespace: string, factIds: string[]): Record<string, FactRow> {
  const ids = factIds.filter(Boolean).map(String);
  if (!ids.length) return {};
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.all<Record<string, unknown>>(
    `SELECT id,user_id,fact_type,content,confidence,sensitivity,status,valid_until,injectable,user_disabled,
            source_memory_output_ids,active_source_memory_output_ids,slot_key,updated_at
     FROM profile_facts WHERE user_id = ? AND id IN (${placeholders})`,
    [namespace, ...ids],
  );
  const result: Record<string, FactRow> = {};
  for (const row of rows) {
    const fact = decodeFact(row);
    if (isActiveProfileFact(fact) && (fact.sensitivity === 'low' || fact.sensitivity === 'medium')) result[fact.id] = fact;
  }
  return result;
}

export function softDeleteProfileFact(db: Db, namespace: string, factId: string): FactRow {
  const row = db.get<Record<string, unknown>>('SELECT * FROM profile_facts WHERE id = ? AND user_id = ?', [factId, namespace]);
  if (!row) throw new Error('Memory not found.');
  const before = decodeFact(row);
  const now = utcNowSeconds();
  db.run("UPDATE profile_facts SET status = 'deleted', updated_at = ? WHERE id = ? AND user_id = ?", [now, factId, namespace]);
  const after = readFact(db, factId);
  insertAudit(db, { userId: namespace, action: 'delete_profile_fact', objectType: 'user_profile_facts', objectId: factId, beforeState: before, afterState: after, now });
  return after;
}

function readFact(db: Db, factId: string): FactRow {
  const row = db.get<Record<string, unknown>>('SELECT * FROM profile_facts WHERE id = ?', [factId]);
  if (!row) throw new Error('Profile fact not found.');
  return decodeFact(row);
}

export function getProfileFactRow(db: Db, namespace: string, factId: string): FactRow {
  const row = db.get<Record<string, unknown>>('SELECT * FROM profile_facts WHERE id = ? AND user_id = ?', [factId, namespace]);
  if (!row) throw new Error('Profile fact not found.');
  return decodeFact(row);
}

export interface UpsertFactInput {
  userId: string;
  factType: string;
  content: string;
  structuredPayload?: Record<string, unknown>;
  confidence?: number;
  sensitivity?: string | null;
  sourceEventIds?: string[];
  providerRefs?: unknown[];
  status?: string;
  validUntil?: string | null;
  sourceMemoryOutputIds?: string[];
  activeSourceMemoryOutputIds?: string[];
  memoryPipelineManaged?: boolean;
  sourceUpdatedAt?: string | null;
  injectable?: boolean;
  conflictGroupId?: string | null;
  now?: string;
  targetFactId?: string | null;
  manualReplace?: boolean;
  preserveStatus?: boolean;
}

export function upsertProfileFact(db: Db, input: UpsertFactInput): FactRow {
  const now = input.now ?? utcNowSeconds();
  const factType = requireProfileFactType(input.factType);
  const content = String(input.content ?? '').trim();
  if (!content) throw new Error('Profile fact content is required.');
  const sensitivity = normalizeProfileSensitivity(factType, input.sensitivity ?? null);
  if (sensitivity === 'high' || sensitivity === 'restricted') throw new Error('Restricted information cannot be stored as long-term memory.');
  const status = normalizeProfileFactStatus(input.status ?? 'active');
  const sourceEventIds = uniqueSorted(normalizeList(input.sourceEventIds ?? []));
  const sourceOutputIds = uniqueSorted(normalizeList(input.sourceMemoryOutputIds ?? []));
  const activeOutputIds = uniqueSorted(normalizeList(input.activeSourceMemoryOutputIds ?? sourceOutputIds));
  const pipelineManaged = input.memoryPipelineManaged ?? sourceOutputIds.length > 0;
  const providerRefs = [...(input.providerRefs ?? [])];
  const payload = { ...(input.structuredPayload ?? {}) };
  const normalisedClaim = normalizeFactClaim(content);

  const targetFactId = String(input.targetFactId ?? '');
  let targetRow: FactRow | null = null;
  if (targetFactId) {
    const target = db.get<Record<string, unknown>>(
      "SELECT * FROM profile_facts WHERE id = ? AND user_id = ? AND status <> 'deleted'",
      [targetFactId, input.userId],
    );
    if (!target) throw new Error('Profile fact not found.');
    targetRow = decodeFact(target);
  }
  const storedStatus = input.preserveStatus && targetRow ? targetRow.status : status;
  const slotKey = isRootProfileNamespace(input.userId) ? slotKeyForFact(factType) : null;
  const crossSlotSupersededIds: string[] = [];

  // 先查人工保护，再做跨槽去重；否则一次被拒的重放仍可能停用其它槽。
  if (!input.manualReplace) {
    const protectedRows = db.all<Record<string, unknown>>(
      `SELECT * FROM profile_facts WHERE user_id = ? AND status <> 'deleted'
         AND (user_disabled = 1 OR (? = 1 AND memory_pipeline_managed = 0 AND slot_key IS NOT NULL))`,
      [input.userId, pipelineManaged ? 1 : 0],
    );
    for (const row of protectedRows) {
      const fact = decodeFact(row);
      if (fact.id === targetFactId || (slotKey && fact.slot_key === slotKey)
        || sameProfileClaim(factType, fact.content, content)) {
        return { ...fact, _slot_outcome: 'protected' };
      }
    }
  }

  if (slotKey && status === 'active') {
    const others = storedStatus === 'active'
      ? db.all<Record<string, unknown>>(
        "SELECT * FROM profile_facts WHERE user_id = ? AND status = 'active' AND slot_key IS NOT NULL AND slot_key <> ?",
        [input.userId, slotKey],
      )
      : [];
    for (const otherRow of others) {
      const other = decodeFact(otherRow);
      if (pipelineManaged && isProtectedProfileFact(other)) continue;
      if (hasContrastingTerms(content, other.content)) continue;
      if (claimSimilarity(other.content, content) < FACT_SIMILARITY_THRESHOLD) continue;
      db.run("UPDATE profile_facts SET status = 'outdated', injectable = 0, updated_at = ? WHERE id = ?", [now, other.id]);
      insertAudit(db, { userId: input.userId, action: 'supersede_cross_slot', objectType: 'user_profile_facts', objectId: other.id, beforeState: other, afterState: { ...other, status: 'outdated', superseded_by_slot: slotKey }, now });
      crossSlotSupersededIds.push(other.id);
    }
    const slotRow = targetRow ? null : db.get<Record<string, unknown>>(
      `SELECT * FROM profile_facts WHERE user_id = ? AND slot_key = ? AND status <> 'deleted'
       ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
      [input.userId, slotKey],
    );
    const currentRow = targetRow ?? (slotRow ? decodeFact(slotRow) : null);
    if (currentRow) {
      return applySlotUpdate(db, {
        userId: input.userId, slotKey, factType, content, structuredPayload: payload,
        confidence: clamp(num(input.confidence, 0.5)), sensitivity, sourceEventIds, sourceOutputIds,
        activeOutputIds, validUntil: input.validUntil ?? null, sourceUpdatedAt: input.sourceUpdatedAt ?? null,
        memoryPipelineManaged: pipelineManaged, manualReplace: input.manualReplace === true,
        storedStatus, now, current: currentRow, crossSlotSupersededIds,
      });
    }
  }

  const candidates = db.all<Record<string, unknown>>(
    "SELECT * FROM profile_facts WHERE user_id = ? AND fact_type = ? AND status <> 'deleted' ORDER BY updated_at DESC",
    [input.userId, factType],
  ).map(decodeFact);
  let existing = candidates.find(fact => normalizeFactClaim(fact.content) === normalisedClaim) ?? null;
  if (!existing) {
    existing = candidates.find(fact => !hasContrastingTerms(content, fact.content)
      && claimSimilarity(fact.content, content) >= FACT_SIMILARITY_THRESHOLD) ?? null;
  }
  if (!existing) {
    const canonicalKey = semanticCanonicalKey(factType, content);
    if (canonicalKey) {
      existing = candidates.find(fact => !hasContrastingTerms(content, fact.content)
        && semanticCanonicalKey(factType, fact.content) === canonicalKey) ?? null;
    }
  }
  if (targetRow) existing = targetRow;

  let savedId: string;
  let before: unknown = {};
  if (existing) {
    const priorSources = normalizeList(existing.source_event_ids);
    const priorOutputs = normalizeList(existing.source_memory_output_ids);
    const mergedSources = uniqueSorted([...priorSources, ...sourceEventIds]);
    const mergedOutputs = uniqueSorted([...priorOutputs, ...sourceOutputIds]);
    const mergedActive = uniqueSorted([...normalizeList(existing.active_source_memory_output_ids), ...activeOutputIds]);
    const hasNewEvidence = mergedSources.length > new Set(priorSources).size || mergedOutputs.length > new Set(priorOutputs).size;
    const incomingConfidence = clamp(num(input.confidence, 0.5));
    let mergedConfidence = Math.max(clamp(num(existing.confidence)), incomingConfidence);
    if (hasNewEvidence && incomingConfidence > 0) mergedConfidence = Math.min(0.99, mergedConfidence + (1 - mergedConfidence) * 0.08);
    const mergedPayload = { ...existing.structured_payload, ...payload };
    const mergedRefs = [...(existing.provider_refs ?? [])];
    const seenRefs = new Set(mergedRefs.map(ref => jsonText(ref)));
    for (const ref of providerRefs) {
      const encoded = jsonText(ref);
      if (seenRefs.has(encoded)) continue;
      seenRefs.add(encoded);
      mergedRefs.push(ref);
    }
    db.run(
      `UPDATE profile_facts SET structured_payload = ?, confidence = ?, sensitivity = ?,
         source_event_ids = ?, provider_refs = ?, status = ?, valid_until = ?, source_updated_at = ?,
         source_memory_output_ids = ?, active_source_memory_output_ids = ?, memory_pipeline_managed = ?,
         injectable = ?, conflict_group_id = ?, updated_at = ?, slot_key = COALESCE(slot_key, ?)
       WHERE id = ?`,
      [jsonText(mergedPayload), mergedConfidence, sensitivity, jsonText(mergedSources), jsonText(mergedRefs),
        storedStatus, input.validUntil ?? existing.valid_until, input.sourceUpdatedAt ?? existing.source_updated_at ?? now,
        jsonText(mergedOutputs), jsonText(mergedActive), existing.memory_pipeline_managed || pipelineManaged ? 1 : 0,
        input.injectable !== false && storedStatus === 'active' ? 1 : 0, input.conflictGroupId ?? null,
        now, slotKey, existing.id],
    );
    savedId = existing.id;
    before = existing;
  } else {
    savedId = randomUUID();
    db.run(
      `INSERT INTO profile_facts
        (id, user_id, fact_type, content, structured_payload, confidence, sensitivity, source_event_ids,
         provider_refs, status, valid_from, valid_until, created_at, updated_at, usage_count, last_usage,
         source_updated_at, source_memory_output_ids, active_source_memory_output_ids, memory_pipeline_managed,
         injectable, conflict_group_id, slot_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      [savedId, input.userId, factType, content, jsonText(payload), clamp(num(input.confidence, 0.5)),
        sensitivity, jsonText(sourceEventIds), jsonText(providerRefs), status, now, input.validUntil ?? null,
        now, now, input.sourceUpdatedAt ?? now, jsonText(sourceOutputIds), jsonText(activeOutputIds),
        pipelineManaged ? 1 : 0, input.injectable !== false ? 1 : 0, input.conflictGroupId ?? null, slotKey],
    );
  }
  const saved = readFact(db, savedId);
  insertAudit(db, { userId: input.userId, action: 'add_profile_fact', objectType: 'user_profile_facts', objectId: savedId, beforeState: before, afterState: saved, now });
  return { ...saved, cross_slot_superseded_ids: [...crossSlotSupersededIds] };
}

interface SlotUpdateInput {
  userId: string; slotKey: string; factType: string; content: string;
  structuredPayload: Record<string, unknown>; confidence: number; sensitivity: string;
  sourceEventIds: string[]; sourceOutputIds: string[]; activeOutputIds: string[];
  validUntil: string | null; sourceUpdatedAt: string | null; memoryPipelineManaged: boolean;
  manualReplace: boolean; storedStatus: string; now: string; current: FactRow; crossSlotSupersededIds: string[];
}

function applySlotUpdate(db: Db, input: SlotUpdateInput): FactRow {
  const { userId, slotKey, factType, content, structuredPayload, confidence, sensitivity,
    sourceEventIds, sourceOutputIds, activeOutputIds, validUntil, sourceUpdatedAt,
    memoryPipelineManaged, manualReplace, storedStatus, now, current, crossSlotSupersededIds } = input;
  const currentContent = current.content;
  const managedBy = memoryPipelineManaged ? 'pipeline' : 'agent';
  const reinforce = !manualReplace && current.status === 'active' && sameProfileClaim(factType, currentContent, content);
  const currentPayload = { ...(current.structured_payload ?? {}) };
  const priorSources = normalizeList(current.source_event_ids);
  const priorOutputs = normalizeList(current.source_memory_output_ids);
  const mergedSources = uniqueSorted([...priorSources, ...sourceEventIds]);
  const mergedOutputs = uniqueSorted([...priorOutputs, ...sourceOutputIds]);
  const nextActive = reinforce && memoryPipelineManaged
    ? uniqueSorted([...current.active_source_memory_output_ids, ...activeOutputIds]) : activeOutputIds;

  let nextContent: string, mergedConfidence: number;
  let mergedPayload: Record<string, unknown>, nextValidUntil: string | null, nextSensitivity: string;
  if (reinforce) {
    const hasNewEvidence = mergedSources.length > priorSources.length || mergedOutputs.length > priorOutputs.length;
    nextContent = currentContent;
    mergedConfidence = Math.max(clamp(num(current.confidence)), confidence);
    if (hasNewEvidence && confidence > 0) mergedConfidence = Math.min(0.99, mergedConfidence + (1 - mergedConfidence) * 0.08);
    mergedPayload = { ...currentPayload, ...structuredPayload };
    nextValidUntil = validUntil ?? current.valid_until;
    nextSensitivity = String(current.sensitivity || sensitivity);
  } else {
    nextContent = content;
    mergedConfidence = Math.min(confidence, replaceConfidence(managedBy));
    const history = manualReplace ? structuredPayload.superseded : currentPayload.superseded;
    const priorChain = Array.isArray(history) ? history : [];
    const superseded = [{
      content: currentContent, confidence: current.confidence, status: current.status,
      fact_type: current.fact_type, at: now, reason: 'slot_replaced',
    }, ...priorChain].slice(0, 3);
    mergedPayload = { ...structuredPayload, superseded };
    nextValidUntil = validUntil;
    nextSensitivity = sensitivity;
  }

  if (storedStatus === 'active') {
    const demoted = db.all<Record<string, unknown>>(
      "SELECT * FROM profile_facts WHERE user_id = ? AND slot_key = ? AND status = 'active' AND id <> ?",
      [userId, slotKey, current.id],
    );
    for (const demotedRow of demoted) {
      const other = decodeFact(demotedRow);
      db.run("UPDATE profile_facts SET status = 'outdated', injectable = 0, updated_at = ? WHERE id = ?", [now, other.id]);
      insertAudit(db, { userId, action: 'deactivate_slot_sibling', objectType: 'user_profile_facts', objectId: other.id, beforeState: other, afterState: { ...other, status: 'outdated', injectable: 0, superseded_by: current.id }, now });
      crossSlotSupersededIds.push(other.id);
    }
  }

  db.run(
    `UPDATE profile_facts SET content = ?, structured_payload = ?, confidence = ?, sensitivity = ?,
       source_event_ids = ?, status = ?, valid_until = ?, source_updated_at = ?,
       source_memory_output_ids = ?, active_source_memory_output_ids = ?, memory_pipeline_managed = ?,
       injectable = ?, slot_key = ?, updated_at = ? WHERE id = ?`,
    [nextContent, jsonText(mergedPayload), mergedConfidence, nextSensitivity, jsonText(mergedSources),
      storedStatus, nextValidUntil, sourceUpdatedAt ?? now, jsonText(mergedOutputs),
      jsonText(nextActive), memoryPipelineManaged ? 1 : 0,
      storedStatus === 'active' && !current.user_disabled ? 1 : 0, slotKey, now, current.id],
  );
  const saved = readFact(db, current.id);
  insertAudit(db, { userId, action: 'slot_profile_fact', objectType: 'user_profile_facts', objectId: current.id, beforeState: current, afterState: saved, now });
  return { ...saved, _slot_outcome: reinforce ? 'reinforced' : 'replaced', cross_slot_superseded_ids: [...crossSlotSupersededIds] };
}

// ---------------------------------------------------------------------------
// 记忆片段
// ---------------------------------------------------------------------------
function collapse(text: unknown): string {
  return String(text ?? '').split(/\s+/).filter(Boolean).join(' ');
}

function truncateChars(text: string, limit: number): string {
  return Array.from(text).slice(0, Math.max(0, limit)).join('');
}

export function listMemoryChunks(db: Db, namespace: string, limit = 20): MemoryChunkRow[] {
  return db.all<Record<string, unknown>>(
    'SELECT * FROM memory_chunks WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?',
    [namespace, Math.max(1, Math.trunc(limit))],
  ).map(decodeChunk);
}

function addMemoryChunk(db: Db, input: { userId: string; chunkType: string; summary: string; rawRef?: Record<string, unknown>; tags?: string[]; sourceEventIds?: string[] }): MemoryChunkRow {
  const now = utcNowSeconds();
  const chunkId = randomUUID();
  db.run(
    `INSERT INTO memory_chunks (id, user_id, chunk_type, summary, raw_ref, tags, source_event_ids, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [chunkId, input.userId, input.chunkType, input.summary, jsonText(input.rawRef ?? {}),
      jsonText(input.tags ?? []), jsonText(input.sourceEventIds ?? []), now, now],
  );
  const saved = decodeChunk(db.get<Record<string, unknown>>('SELECT * FROM memory_chunks WHERE id = ?', [chunkId]) ?? {});
  insertAudit(db, { userId: input.userId, action: 'add_memory_chunk', objectType: 'memory_chunks', objectId: chunkId, beforeState: {}, afterState: saved, now });
  return saved;
}

function touchMemoryChunk(db: Db, userId: string, chunkId: string, changes: {
  summary?: string | null; tags?: string[] | null; sourceEventIds?: string[];
}): MemoryChunkRow | null {
  const row = db.get<Record<string, unknown>>('SELECT * FROM memory_chunks WHERE id = ? AND user_id = ?', [chunkId, userId]);
  if (!row) return null;
  const before = decodeChunk(row);
  const now = utcNowSeconds();
  const nextSummary = changes.summary === null || changes.summary === undefined ? before.summary : changes.summary;
  const nextTags = changes.tags === null || changes.tags === undefined ? before.tags : changes.tags;
  const events = changes.sourceEventIds ? uniqueSorted([...before.source_event_ids, ...changes.sourceEventIds]) : before.source_event_ids;
  db.run('UPDATE memory_chunks SET summary = ?, tags = ?, source_event_ids = ?, updated_at = ? WHERE id = ? AND user_id = ?',
    [nextSummary, jsonText(nextTags), jsonText(events), now, chunkId, userId]);
  const after = decodeChunk(db.get<Record<string, unknown>>('SELECT * FROM memory_chunks WHERE id = ?', [chunkId]) ?? {});
  insertAudit(db, { userId, action: 'touch_memory_chunk', objectType: 'memory_chunks', objectId: chunkId, beforeState: before, afterState: after, now });
  return after;
}

// 同一课件的多次工具调用可累积事件；没有课件标识时，只合并来源完全一致的记录。
function chunkSourceKey(ref: Record<string, unknown>, events: string[]): string {
  if (ref.source === 'chat_tool' && ref.chat_session_id) {
    return canonicalJson({ ...ref, call_id: undefined });
  }
  return canonicalJson([ref, uniqueSorted(events)]);
}

export interface SkippedMemoryWrite { skipped: true; reason: string }
export type SaveChunkResult = (MemoryChunkRow & { outcome: 'created' | 'updated' }) | SkippedMemoryWrite;
export type UpdateChunkResult = (MemoryChunkRow & { outcome: 'updated' }) | SkippedMemoryWrite;

export function saveMemoryChunk(db: Db, userId: string, input: { summary: string; chunkType?: string; tags?: string[]; rawRef?: Record<string, unknown>; sourceEventIds?: string[] }): SaveChunkResult {
  const clean = truncateChars(collapse(input.summary), 600);
  if (!clean) return { skipped: true, reason: 'empty_summary' };
  const cleanTags: string[] = [];
  for (const tag of normalizeList(input.tags ?? [])) {
    const text = truncateChars(collapse(tag), 24);
    if (text && !cleanTags.includes(text)) cleanTags.push(text);
    if (cleanTags.length >= 6) break;
  }
  const chunkType = input.chunkType ?? 'harness_memory';
  const rows = db.all<Record<string, unknown>>(
    'SELECT * FROM memory_chunks WHERE user_id = ? AND chunk_type = ? AND summary = ? ORDER BY updated_at DESC',
    [userId, chunkType, clean],
  );
  if (rows.length) {
    const source = chunkSourceKey(input.rawRef ?? {}, input.sourceEventIds ?? []);
    for (const row of rows) {
      const chunk = decodeChunk(row);
      if (chunkSourceKey(chunk.raw_ref, chunk.source_event_ids) !== source) continue;
      const touched = touchMemoryChunk(db, userId, chunk.id, {
        tags: [...new Set([...chunk.tags, ...cleanTags])], sourceEventIds: input.sourceEventIds,
      });
      if (touched) return { ...touched, outcome: 'updated' };
    }
  }
  const saved = addMemoryChunk(db, { userId, chunkType, summary: clean, rawRef: input.rawRef, tags: cleanTags, sourceEventIds: input.sourceEventIds });
  return { ...saved, outcome: 'created' };
}

export function updateMemoryChunk(db: Db, userId: string, chunkId: string, changes: { summary?: string | null; tags?: string[] | null }): UpdateChunkResult {
  let clean: string | null = null;
  if (changes.summary !== null && changes.summary !== undefined) {
    clean = truncateChars(collapse(changes.summary), 600);
    if (!clean) return { skipped: true, reason: 'empty_summary' };
  }
  let cleanTags: string[] | null = null;
  if (changes.tags !== null && changes.tags !== undefined) {
    cleanTags = [];
    for (const tag of normalizeList(changes.tags)) {
      const text = truncateChars(collapse(tag), 24);
      if (text && !cleanTags.includes(text)) cleanTags.push(text);
      if (cleanTags.length >= 6) break;
    }
  }
  const updated = touchMemoryChunk(db, userId, chunkId, { summary: clean, tags: cleanTags });
  if (!updated) return { skipped: true, reason: 'chunk_not_found' };
  return { ...updated, outcome: 'updated' };
}

export function searchMemoryChunks(db: Db, namespace: string, query: string, limit = 5): MemoryChunkRow[] {
  const size = Math.max(1, Math.min(Math.trunc(limit || 5), 20));
  return selectRelevantMemoryChunks(listMemoryChunks(db, namespace, 200), query, [], size);
}

export function hardDeleteMemoryChunk(db: Db, userId: string, chunkId: string): MemoryChunkRow {
  const row = db.get<Record<string, unknown>>('SELECT * FROM memory_chunks WHERE id = ? AND user_id = ?', [chunkId, userId]);
  if (!row) throw new Error('Memory chunk not found.');
  const before = decodeChunk(row);
  db.run('DELETE FROM memory_chunks WHERE id = ? AND user_id = ?', [chunkId, userId]);
  insertAudit(db, { userId, action: 'delete_memory_chunk', objectType: 'memory_chunks', objectId: chunkId, beforeState: before, afterState: {} });
  return before;
}

// ---------------------------------------------------------------------------
// 摘要索引
// ---------------------------------------------------------------------------
export interface SummaryIndexEntry {
  fact_id: string; profile_user_id: string; fact_type: string; claim: string; confidence: number;
  source_memory_output_ids: string[]; slot_key: string; slot_label: string;
  effective_confidence: number; updated_at: string;
}

export interface MemorySummaryRow {
  user_id: string; summary_text: string; token_count: number; source_run_id: string | null;
  source_fact_ids: string[]; summary_index_json: SummaryIndexEntry[]; updated_at: string;
}

function decodeSummary(row: Record<string, unknown> | undefined): MemorySummaryRow | null {
  if (!row) return null;
  return {
    user_id: str(row['user_id']), summary_text: str(row['summary_text']), token_count: num(row['token_count']),
    source_run_id: row['source_run_id'] === null || row['source_run_id'] === undefined ? null : str(row['source_run_id']),
    source_fact_ids: normalizeList(jsonDecode<unknown>(row['source_fact_ids'], [])),
    summary_index_json: jsonDecode<SummaryIndexEntry[]>(row['summary_index_json'], []),
    updated_at: str(row['updated_at']),
  };
}

function recencyKey(entry: SummaryIndexEntry): number {
  const parsed = parseUtc(entry.updated_at);
  return parsed ? -parsed.getTime() : 0;
}

function buildSummaryIndex(db: Db, rootUserId: string, tokenBudget: number): { text: string; tokenCount: number; factIds: string[]; entries: SummaryIndexEntry[] } {
  const now = utcNowSeconds();
  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM profile_facts WHERE (user_id = ? OR user_id LIKE ?) AND status = 'active' AND injectable = 1 AND user_disabled = 0
       AND sensitivity IN ('low','medium') AND (valid_until IS NULL OR valid_until >= ?)
     ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, usage_count DESC,
              COALESCE(last_usage, source_updated_at, updated_at) DESC, id`,
    [rootUserId, `${rootUserId}-sess-%`, now, rootUserId],
  );
  const entries: SummaryIndexEntry[] = [];
  for (const row of rows) {
    const fact = decodeFact(row);
    const slotKey = String(fact.slot_key ?? '');
    const effective = effectiveConfidence(fact.confidence, slotKey, fact.updated_at);
    if (slotKey && effective < SLOT_INJECT_MIN_EFFECTIVE) continue;
    entries.push({
      fact_id: fact.id, profile_user_id: fact.user_id, fact_type: fact.fact_type,
      claim: String(fact.content ?? '').trim(), confidence: Math.round(num(fact.confidence) * 10_000) / 10_000,
      source_memory_output_ids: fact.active_source_memory_output_ids,
      slot_key: slotKey, slot_label: slotKey ? slotLabel(slotKey) : '',
      effective_confidence: Math.round(effective * 10_000) / 10_000, updated_at: String(fact.updated_at ?? ''),
    });
  }
  entries.sort((a, b) => {
    const byRoot = (a.profile_user_id === rootUserId ? 0 : 1) - (b.profile_user_id === rootUserId ? 0 : 1);
    if (byRoot) return byRoot;
    if (Boolean(a.slot_key) !== Boolean(b.slot_key)) return a.slot_key ? -1 : 1;
    if (a.effective_confidence !== b.effective_confidence) return b.effective_confidence - a.effective_confidence;
    return recencyKey(a) - recencyKey(b);
  });
  const budget = Math.max(0, Math.trunc(tokenBudget));
  if (budget === 0 || !entries.length) return { text: '', tokenCount: 0, factIds: [], entries: [] };
  const header = '# User profile memory index';
  let kept: string[] = estimateTextTokens(header) <= budget ? [header] : [];
  const keptEntries: SummaryIndexEntry[] = [];
  for (const entry of entries) {
    const namespace = entry.profile_user_id === rootUserId ? 'global' : entry.profile_user_id;
    const line = `- [${namespace}/${entry.fact_type}] ${entry.claim}`;
    if (estimateTextTokens([...kept, line].join('\n').trim()) <= budget) {
      kept.push(line); keptEntries.push(entry);
    } else if (!keptEntries.length && estimateTextTokens(line) <= budget) {
      kept = [line]; keptEntries.push(entry);
    }
  }
  const text = kept.join('\n').trim();
  return { text, tokenCount: estimateTextTokens(text), factIds: keptEntries.map(entry => entry.fact_id).filter(Boolean), entries: keptEntries };
}

export function writeSummary(db: Db, rootUserId: string, options: { sourceRunId: string | null; tokenBudget: number; now: string }): { summary_text: string; token_count: number; source_fact_ids: string[]; summary_index_json: SummaryIndexEntry[] } {
  const built = buildSummaryIndex(db, rootUserId, options.tokenBudget);
  db.run(
    `INSERT INTO memory_summaries (user_id, summary_text, token_count, source_run_id, source_fact_ids, summary_index_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET summary_text = excluded.summary_text, token_count = excluded.token_count,
       source_run_id = excluded.source_run_id, source_fact_ids = excluded.source_fact_ids,
       summary_index_json = excluded.summary_index_json, updated_at = excluded.updated_at`,
    [rootUserId, built.text, built.tokenCount, options.sourceRunId, jsonText(built.factIds), jsonText(built.entries), options.now],
  );
  return { summary_text: built.text, token_count: built.tokenCount, source_fact_ids: built.factIds, summary_index_json: built.entries };
}

export function getMemorySummary(db: Db, rootUserId: string): MemorySummaryRow | null {
  return decodeSummary(db.get<Record<string, unknown>>('SELECT * FROM memory_summaries WHERE user_id = ?', [rootUserId]));
}

export function refreshMemorySummary(db: Db, rootUserId: string, tokenBudget = 600): MemorySummaryRow | null {
  return db.transaction(() => {
    const existing = getMemorySummary(db, rootUserId);
    const built = buildSummaryIndex(db, rootUserId, Math.max(0, Math.trunc(tokenBudget)));
    if (existing && existing.summary_text === built.text && existing.token_count === built.tokenCount
      && jsonText(existing.source_fact_ids) === jsonText(built.factIds)
      && jsonText(existing.summary_index_json) === jsonText(built.entries)) return existing;
    const written = writeSummary(db, rootUserId, { sourceRunId: existing?.source_run_id ?? null, tokenBudget: Math.max(0, Math.trunc(tokenBudget)), now: utcNowSeconds() });
    return getMemorySummary(db, rootUserId) ?? {
      user_id: rootUserId, summary_text: written.summary_text, token_count: written.token_count,
      source_run_id: existing?.source_run_id ?? null, source_fact_ids: written.source_fact_ids,
      summary_index_json: written.summary_index_json, updated_at: utcNowSeconds(),
    };
  });
}

// ---------------------------------------------------------------------------
// 检索 / agent 写入
// ---------------------------------------------------------------------------
export function searchProfileFacts(db: Db, namespace: string, query: string, limit: number): Array<{ id: string; fact_type: string; content: string; confidence: number; managed_by: string; updated_at: string }> {
  const size = Math.max(1, Math.min(Math.trunc(limit || 5), 20));
  let facts = listProfileFacts(db, namespace).filter(isActiveProfileFact);
  const tokens = memoryChunkQueryTokens(query);
  if (tokens.size) {
    facts = facts.filter(fact => {
      const haystack = `${fact.fact_type ?? ''} ${fact.content ?? ''}`.toLowerCase();
      return [...tokens].some(token => haystack.includes(token));
    });
  }
  return facts.slice(0, size).map(fact => ({
    id: fact.id, fact_type: fact.fact_type, content: fact.content, confidence: fact.confidence,
    managed_by: fact.memory_pipeline_managed ? 'pipeline' : 'agent', updated_at: fact.updated_at,
  }));
}

export type RememberFactResult = (FactRow & { managed_by: 'agent' }) | SkippedMemoryWrite;

export function rememberProfileFact(db: Db, namespace: string, input: { factType: string; content: string; confidence?: number | null; sourceEventIds?: string[] }): RememberFactResult {
  const clean = truncateChars(collapse(input.content), 600);
  if (!clean) return { skipped: true, reason: 'empty_content' };
  if (!ownEntry(AGENT_WRITABLE_PROFILE_FACT_TYPES, String(input.factType ?? ''))) {
    return { skipped: true, reason: 'fact_type_not_agent_writable' };
  }
  const saved = db.transaction(() => upsertProfileFact(db, {
    userId: namespace, factType: input.factType, content: clean,
    confidence: clamp(num(input.confidence ?? 0.85, 0.85)),
    sourceEventIds: normalizeList(input.sourceEventIds ?? []),
  }));
  if (saved._slot_outcome === 'protected') return { skipped: true, reason: 'profile_slot_disabled' };
  return { ...saved, managed_by: 'agent' };
}

// ---------------------------------------------------------------------------
// 使用奖励
// ---------------------------------------------------------------------------
export function recordInjectedMemoryUsage(db: Db, input: { factRefs: ReadonlyArray<readonly [string, string]>; sourceOutputIds?: Iterable<string> }): void {
  const now = utcNowSeconds();
  const uniqueFacts = [...new Set(input.factRefs.filter(([namespace, factId]) => Boolean(namespace) && Boolean(factId)).map(([namespace, factId]) => `${namespace}\u0000${factId}`))]
    .map(key => key.split('\u0000') as [string, string]);
  const uniqueOutputs = [...new Set([...(input.sourceOutputIds ?? [])].filter(Boolean).map(String))];
  if (!uniqueFacts.length && !uniqueOutputs.length) return;
  const usageWatermark = `${utcNowMicros()}:usage`;
  db.transaction(() => {
    for (const [namespace, factId] of uniqueFacts) {
      db.run('UPDATE profile_facts SET usage_count = usage_count + 1, last_usage = ? WHERE user_id = ? AND id = ?', [now, namespace, factId]);
    }
    const owners = new Set<string>();
    for (const outputId of uniqueOutputs) {
      const row = db.get<{ user_id: string }>('SELECT user_id FROM session_memory_outputs WHERE id = ?', [outputId]);
      if (row?.user_id) owners.add(String(row.user_id).split('-sess-')[0] ?? row.user_id);
      db.run('UPDATE session_memory_outputs SET usage_count = usage_count + 1, last_usage = ? WHERE id = ?', [now, outputId]);
    }
    for (const owner of [...owners].sort()) enqueuePhase2Job(db, owner, usageWatermark);
  });
}

// Phase-2 入队（供注入奖励使用；完整作业实现见 jobs.ts）
export function enqueuePhase2Job(db: Db, userId: string, watermark?: string | null): void {
  const now = utcNowSeconds();
  db.run(
    `INSERT INTO memory_jobs (kind, user_id, job_key, status, retry_remaining, input_watermark, input_generation, created_at, updated_at)
     VALUES ('phase2', ?, ?, 'pending', 3, ?, 1, ?, ?)
     ON CONFLICT (kind, user_id, job_key) DO UPDATE SET
       status = CASE WHEN memory_jobs.status IN ('running','backoff','exhausted') THEN memory_jobs.status ELSE 'pending' END,
       input_watermark = excluded.input_watermark, input_generation = memory_jobs.input_generation + 1,
       updated_at = excluded.updated_at`,
    [userId, userId, `${utcNowMicros()}:phase2:${randomUUID()}:${String(watermark ?? '').slice(0, 200)}`, now, now],
  );
}

export { canonicalJson, sha256Hex };
