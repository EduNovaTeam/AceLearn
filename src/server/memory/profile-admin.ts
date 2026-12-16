/** 用户画像/学习记忆管理面：槽位载荷、改值/停用恢复/历史回滚、证据读删、片段删除。 */
import type { Db } from '@/server/db';
import { parseMessageContent } from '@/server/chat/store';
import {
  PROFILE_SLOT_CATALOG, PROFILE_SLOT_FAMILIES, effectiveConfidence, slotFamily, slotLabel,
} from './catalog';
import { canonicalProfileUserId, numericUserId } from './namespaces';
import {
  decodeFact, getProfileFactRow, hardDeleteMemoryChunk, insertAudit, listMemoryChunks,
  listProfileFacts, upsertProfileFact, type FactRow, type MemoryChunkRow,
} from './repository';
import {
  canonicalJson, clamp, isoSeconds, jsonDecode, jsonText, normalizeList, sha256Hex, utcNowSeconds,
} from './text';

export class ProfileAdminError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ProfileAdminError';
    this.status = status;
  }
}

export interface ProfileSlotPayload {
  slot_key: string; family: string; family_label: string; label: string; fact_id: string;
  value: string; fact_type: string; status: string; confidence: number; effective_confidence: number;
  evidence_count: number; managed_by: string; updated_at: string;
  superseded: Array<{ content: string; at: string }>;
}

export interface ProfileSlotFamilyPayload { family: string; label: string }

export interface LearnerProfilePayload {
  user: {
    id: string; email: null; locale: null; timezone: null; memory_enabled: number;
    personalization_enabled: number; disabled_tools: string[]; quick_answer_options_enabled: number;
  };
  profile_slots: ProfileSlotPayload[];
  profile_slot_families: ProfileSlotFamilyPayload[];
  memory_chunks: MemoryChunkRow[];
}

const SLOT_KEYS = Object.keys(PROFILE_SLOT_CATALOG);

function displayedConfidence(fact: FactRow): { confidence: number; effective_confidence: number } {
  return {
    confidence: Math.round(fact.confidence * 10_000) / 10_000,
    effective_confidence: Math.round(effectiveConfidence(fact.confidence, fact.slot_key, fact.updated_at) * 10_000) / 10_000,
  };
}

export function buildProfileSlotPayloads(facts: FactRow[] | null | undefined): ProfileSlotPayload[] {
  const grouped: Record<string, ProfileSlotPayload[]> = {};
  for (const key of SLOT_KEYS) grouped[key] = [];
  for (const fact of facts ?? []) {
    const slotKey = String(fact.slot_key ?? '');
    if (!Array.isArray(grouped[slotKey])) continue;
    if (String(fact.status ?? 'active') === 'deleted') continue;
    const payload = fact.structured_payload && typeof fact.structured_payload === 'object' ? fact.structured_payload : {};
    const chain = Array.isArray(payload['superseded']) ? payload['superseded'] as unknown[] : [];
    const family = slotFamily(slotKey);
    grouped[slotKey].push({
      slot_key: slotKey, family,
      family_label: Object.hasOwn(PROFILE_SLOT_FAMILIES, family) ? PROFILE_SLOT_FAMILIES[family].label : family,
      label: slotLabel(slotKey), fact_id: String(fact.id ?? ''), value: String(fact.content ?? ''),
      fact_type: String(fact.fact_type ?? ''), status: String(fact.status ?? 'active'),
      ...displayedConfidence(fact),
      evidence_count: normalizeList(fact.source_event_ids).length,
      managed_by: fact.memory_pipeline_managed ? 'pipeline' : 'agent',
      updated_at: String(fact.updated_at ?? ''),
      superseded: chain
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .map(item => ({ content: String(item['content'] ?? ''), at: String(item['at'] ?? '') })).slice(0, 3),
    });
  }
  const slots: ProfileSlotPayload[] = [];
  for (const slotKey of SLOT_KEYS) {
    slots.push(...grouped[slotKey].slice().sort((left, right) => {
      if ((left.status === 'active') !== (right.status === 'active')) return left.status === 'active' ? -1 : 1;
      const delta = Number(right.effective_confidence) - Number(left.effective_confidence);
      if (delta !== 0) return delta;
      return left.updated_at < right.updated_at ? -1 : left.updated_at > right.updated_at ? 1 : 0;
    }));
  }
  return slots;
}

export function slotFamiliesPayload(): ProfileSlotFamilyPayload[] {
  return Object.entries(PROFILE_SLOT_FAMILIES).map(([family, entry]) => ({ family, label: entry.label }));
}

export function readLearnerProfile(db: Db, namespace: string, flags: { memory: boolean; personalization: boolean }): LearnerProfilePayload {
  return {
    user: {
      id: namespace, email: null, locale: null, timezone: null,
      memory_enabled: flags.memory ? 1 : 0,
      personalization_enabled: flags.personalization ? 1 : 0,
      disabled_tools: [], quick_answer_options_enabled: 0,
    },
    profile_slots: buildProfileSlotPayloads(listProfileFacts(db, namespace)),
    profile_slot_families: slotFamiliesPayload(),
    memory_chunks: listMemoryChunks(db, namespace),
  };
}

const SLOT_STATUSES = ['active', 'outdated', 'deleted'];
const MANUAL_CONFIDENCE_FLOOR = 0.05;
const MANUAL_CONFIDENCE_CEIL = 0.99;

export interface SlotPatchInput { value?: string | null; status?: string | null; confidenceDelta?: number | null }

function requireFact(db: Db, namespace: string, factId: string): FactRow {
  try {
    return getProfileFactRow(db, namespace, factId);
  } catch {
    throw new ProfileAdminError('画像条目不存在。', 404);
  }
}

function applyManualValue(db: Db, namespace: string, fact: FactRow, value: string, now: string, history = fact.structured_payload.superseded): FactRow {
  try {
    return upsertProfileFact(db, {
      userId: namespace, factType: fact.fact_type, content: value,
      structuredPayload: { superseded: history }, confidence: fact.confidence,
      sensitivity: fact.sensitivity, status: 'active', memoryPipelineManaged: false,
      sourceUpdatedAt: now, now, targetFactId: fact.id,
      manualReplace: true, preserveStatus: true,
    });
  } catch (error) {
    if ((error as Error).message === 'Profile fact not found.') throw new ProfileAdminError('画像条目不存在。', 404);
    throw error;
  }
}

export function updateProfileSlot(db: Db, namespace: string, factId: string, changes: SlotPatchInput): FactRow {
  const newValue = changes.value === null || changes.value === undefined ? '' : String(changes.value).trim();
  const newStatus = changes.status === null || changes.status === undefined ? '' : String(changes.status).trim();
  const delta = changes.confidenceDelta === null || changes.confidenceDelta === undefined ? null : Number(changes.confidenceDelta);
  if (newStatus && !SLOT_STATUSES.includes(newStatus)) throw new ProfileAdminError('不支持的画像条目状态。', 400);
  if (!newValue && !newStatus && delta === null) throw new ProfileAdminError('没有可更新的内容。', 400);
  const now = utcNowSeconds();
  const fact = requireFact(db, namespace, factId);
  if (String(fact.status ?? '') === 'deleted') throw new ProfileAdminError('画像条目不存在。', 404);

  let result = fact;
  let crossSlotSupersededIds: string[] = [];
  if (newValue && newValue !== String(fact.content ?? '').trim()) {
    result = applyManualValue(db, namespace, fact, newValue, now);
    crossSlotSupersededIds = [...(result.cross_slot_superseded_ids ?? [])];
    insertAudit(db, { userId: namespace, action: 'edit_profile_slot', objectType: 'user_profile_facts', objectId: factId, beforeState: fact, afterState: result, now });
  }

  const updates: Record<string, unknown> = {};
  if (newStatus && (newStatus !== result.status || (newStatus === 'outdated' && !result.user_disabled))) {
    updates['status'] = newStatus;
    updates['injectable'] = newStatus === 'active' ? 1 : 0;
    updates['user_disabled'] = newStatus === 'active' ? 0 : 1;
    if (newStatus === 'active' && result.memory_pipeline_managed && !result.active_source_memory_output_ids.length) {
      updates['memory_pipeline_managed'] = 0;
    }
  }
  if (delta !== null && delta !== 0) {
    updates['confidence'] = clamp(Number(result.confidence ?? 0) + delta, MANUAL_CONFIDENCE_FLOOR, MANUAL_CONFIDENCE_CEIL);
  }
  if (Object.keys(updates).length) {
    const beforeState = result;
    if (updates['status'] === 'active' && result.slot_key) {
      const demoted = db.all<Record<string, unknown>>(
        "SELECT * FROM profile_facts WHERE user_id = ? AND slot_key = ? AND status = 'active' AND id <> ?",
        [namespace, result.slot_key, factId],
      );
      if (demoted.length) {
        db.run("UPDATE profile_facts SET status = 'outdated', injectable = 0, updated_at = ? WHERE user_id = ? AND slot_key = ? AND status = 'active' AND id <> ?",
          [now, namespace, result.slot_key, factId]);
        for (const row of demoted) {
          const other = decodeFact(row);
          crossSlotSupersededIds.push(other.id);
          insertAudit(db, { userId: namespace, action: 'deactivate_slot_sibling', objectType: 'user_profile_facts', objectId: other.id, beforeState: other, afterState: { ...other, status: 'outdated', injectable: 0, superseded_by: factId }, now });
        }
      }
    }
    const columns = Object.keys(updates);
    const assignments = columns.map(column => `${column} = ?`).join(', ');
    db.run(`UPDATE profile_facts SET ${assignments}, updated_at = ? WHERE id = ?`,
      [...columns.map(column => updates[column]), now, factId]);
    result = requireFact(db, namespace, factId);
    insertAudit(db, { userId: namespace, action: 'manage_profile_slot', objectType: 'user_profile_facts', objectId: factId, beforeState, afterState: { ...result, changed: columns.slice().sort() }, now });
  }
  return { ...result, cross_slot_superseded_ids: [...crossSlotSupersededIds] };
}

export function restoreProfileSlotValue(db: Db, namespace: string, factId: string, index: number, evidenceVersion: unknown): FactRow {
  const fact = requireEvidenceVersion(db, namespace, factId, evidenceVersion);
  const history = fact.structured_payload.superseded;
  const chain = Array.isArray(history) ? [...history] : [];
  const position = index;
  if (!Number.isInteger(position) || position < 0 || position >= chain.length) throw new ProfileAdminError('历史记录不存在。', 404);
  const entry = chain[position];
  const restored = entry && typeof entry === 'object' ? String((entry as Record<string, unknown>)['content'] ?? '').trim() : '';
  if (!restored) throw new ProfileAdminError('历史记录不存在。', 404);
  if (restored === fact.content) return { ...fact, cross_slot_superseded_ids: [] };
  const now = utcNowSeconds();
  chain.splice(position, 1);
  const saved = applyManualValue(db, namespace, fact, restored, now, chain);
  insertAudit(db, { userId: namespace, action: 'restore_profile_slot_value', objectType: 'user_profile_facts', objectId: factId, beforeState: fact, afterState: { ...saved, restored_from: position }, now });
  return saved;
}

export const EVIDENCE_DELETABLE_KINDS = ['event', 'memory_output', 'superseded'];

export interface ProfileEvidenceItem {
  ref: string; kind: string; kind_label: string; title: string; content: string;
  occurred_at: string; synthetic: boolean; session_id?: string | null;
}

export interface ProfileSlotEvidencePayload {
  fact_id: string; slot_key: string; value: string; evidence_count: number; evidence_version: string;
  status: string; confidence: number; effective_confidence: number; memory_pipeline_managed: number; updated_at: string;
  deletable_kinds: string[]; evidence: ProfileEvidenceItem[];
}

const CHAT_MESSAGE_REF_PREFIX = 'chat_message:';

function learningEventEvidenceText(row: Record<string, unknown>): { title: string; content: string } {
  let title = String(row['subject'] ?? row['event_type'] ?? '').trim();
  if (!title || title.toLowerCase() === 'unknown') title = '学习事件';
  let content = String(row['content'] ?? '').trim();
  if (content.startsWith('{')) {
    const parsed = jsonDecode<Record<string, unknown> | null>(content, null);
    if (parsed && typeof parsed === 'object') content = String(parsed['message'] ?? parsed['content'] ?? '').trim() || content;
  }
  return { title, content };
}

function evidenceSnapshot(db: Db, fact: FactRow): { evidence: ProfileEvidenceItem[]; version: string } {
  const evidence: ProfileEvidenceItem[] = [];
  const root = canonicalProfileUserId(fact.user_id);
  const eventIds = fact.source_event_ids;
  const aliases = new Map<string, string>();
  const lookupIds: string[] = [];
  for (const eventId of eventIds) {
    lookupIds.push(eventId);
    if (eventId.startsWith('learning_event:')) {
      const bare = eventId.split(':', 2)[1] ?? '';
      aliases.set(eventId, bare);
      lookupIds.push(bare);
    }
  }
  const eventsById = new Map<string, Record<string, unknown>>();
  if (lookupIds.length) {
    const placeholders = lookupIds.map(() => '?').join(',');
    const rows = db.all<Record<string, unknown>>(
      `SELECT * FROM memory_learning_events WHERE id IN (${placeholders}) AND (user_id = ? OR user_id LIKE ?)`,
      [...lookupIds, root, `${root}-sess-%`],
    );
    for (const row of rows) eventsById.set(String(row['id']), row);
    for (const [prefixed, bare] of aliases) {
      const row = eventsById.get(bare);
      if (row) eventsById.set(prefixed, row);
    }
  }
  for (const eventId of eventIds) {
    const source = eventsById.get(eventId);
    let kindLabel: string, title: string, content = '', occurredAt = '';
    if (source) {
      kindLabel = '学习事件';
      const text = learningEventEvidenceText(source);
      title = text.title; content = text.content; occurredAt = String(source['created_at'] ?? '');
    } else if (eventId.startsWith(CHAT_MESSAGE_REF_PREFIX)) {
      kindLabel = '对话消息'; title = eventId;
    } else if (eventId.startsWith('tool_call:')) {
      kindLabel = '工具调用来源'; title = eventId;
    } else {
      kindLabel = '来源标记'; title = eventId;
    }
    evidence.push({ ref: `event:${eventId}`, kind: 'event', kind_label: kindLabel, title, content, occurred_at: occurredAt, synthetic: source === undefined });
  }

  const outputIds = [...new Set(fact.active_source_memory_output_ids)];
  const outputFingerprints: Array<string | null> = [];
  if (outputIds.length) {
    const placeholders = outputIds.map(() => '?').join(',');
    const rows = db.all<Record<string, unknown>>(
      `SELECT id, source_session_id, session_summary, generated_at, source_fingerprint FROM session_memory_outputs
       WHERE id IN (${placeholders}) AND (user_id = ? OR user_id LIKE ?)`,
      [...outputIds, root, `${root}-sess-%`],
    );
    const byId = new Map(rows.map(row => [String(row['id']), row]));
    for (const outputId of outputIds) {
      const source = byId.get(outputId);
      outputFingerprints.push(source ? String(source['source_fingerprint']) : null);
      evidence.push({
        ref: `memory_output:${outputId}`, kind: 'memory_output', kind_label: '会话记忆摘要',
        title: source ? `会话 ${String(source['source_session_id'] ?? '')}` : outputId,
        content: String(source?.['session_summary'] ?? '').trim(),
        occurred_at: String(source?.['generated_at'] ?? ''), synthetic: source === undefined,
      });
    }
  }

  const payload = fact.structured_payload && typeof fact.structured_payload === 'object' ? fact.structured_payload : {};
  const chain = Array.isArray(payload['superseded']) ? payload['superseded'] as unknown[] : [];
  chain.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const entry = item as Record<string, unknown>;
    evidence.push({
      ref: `superseded:${index}`, kind: 'superseded', kind_label: '被替换的历史值',
      title: '历史值', content: String(entry['content'] ?? ''), occurred_at: String(entry['at'] ?? ''), synthetic: false,
    });
  });

  backfillChatMessageEvidence(db, evidence);
  // 同一秒内也可能替换历史索引或复用输出 ID。使用奖励、审计日志不改变用户确认的证据。
  const version = sha256Hex(canonicalJson({
    fact: { ...fact, usage_count: undefined, last_usage: undefined }, evidence, outputFingerprints,
  }));
  return { evidence, version };
}

/** 由写路由在同一个 BEGIN IMMEDIATE 事务中校验并执行修改。 */
function requireEvidenceVersion(db: Db, namespace: string, factId: string, expected: unknown): FactRow {
  const fact = requireFact(db, namespace, factId);
  if (typeof expected !== 'string' || evidenceSnapshot(db, fact).version !== expected) {
    throw new ProfileAdminError('画像证据已更新，请核对后重试。', 409);
  }
  if (fact.status === 'deleted') throw new ProfileAdminError('画像条目不存在。', 404);
  return fact;
}

export function getProfileSlotEvidence(db: Db, namespace: string, factId: string): ProfileSlotEvidencePayload {
  const fact = requireFact(db, namespace, factId);
  if (fact.status === 'deleted') throw new ProfileAdminError('画像条目不存在。', 404);
  const { evidence, version } = evidenceSnapshot(db, fact);
  const audits = db.all<Record<string, unknown>>(
    'SELECT * FROM memory_audit_logs WHERE user_id = ? AND object_id = ? ORDER BY created_at DESC LIMIT 20',
    [namespace, factId],
  );
  for (const row of audits) {
    evidence.push({
      ref: `audit:${String(row['id'])}`, kind: 'audit', kind_label: '变更记录',
      title: String(row['action'] ?? ''), content: '', occurred_at: String(row['created_at'] ?? ''), synthetic: false,
    });
  }

  return {
    fact_id: factId, slot_key: fact.slot_key ?? '', value: fact.content, evidence_version: version,
    status: fact.status, ...displayedConfidence(fact), memory_pipeline_managed: fact.memory_pipeline_managed,
    updated_at: fact.updated_at, evidence_count: fact.source_event_ids.length,
    deletable_kinds: [...EVIDENCE_DELETABLE_KINDS], evidence,
  };
}

function backfillChatMessageEvidence(db: Db, evidence: ProfileEvidenceItem[]): void {
  const itemsByMessage = new Map<number, ProfileEvidenceItem[]>();
  for (const item of evidence) {
    if (item.kind !== 'event') continue;
    const refId = item.ref.slice('event:'.length);
    if (!refId.startsWith(CHAT_MESSAGE_REF_PREFIX)) continue;
    const raw = refId.slice(CHAT_MESSAGE_REF_PREFIX.length);
    if (!/^\d+$/.test(raw)) continue;
    const messageId = Number.parseInt(raw, 10);
    const list = itemsByMessage.get(messageId) ?? [];
    list.push(item);
    itemsByMessage.set(messageId, list);
  }
  if (!itemsByMessage.size) return;
  const ids = [...itemsByMessage.keys()];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.all<Record<string, unknown>>(
    `SELECT id, role, content, session_id, created_at FROM chat_messages WHERE id IN (${placeholders})`, ids);
  for (const row of rows) {
    const messageId = Number(row['id']);
    const text = parseMessageContent(String(row['content'] ?? '')).text;
    for (const item of itemsByMessage.get(messageId) ?? []) {
      item.title = String(row['role'] ?? '') === 'user' ? '用户消息' : '助手消息';
      item.content = text;
      item.occurred_at = isoSeconds(new Date(Number(row['created_at'] ?? 0)));
      item.session_id = row['session_id'] === null ? null : String(row['session_id']);
      item.synthetic = false;
    }
  }
}

export function deleteProfileFactEvidence(db: Db, namespace: string, factId: string, ref: string, evidenceVersion: unknown): {
  fact_id: string; removed: string; evidence_count: number; status: string;
} {
  const text = String(ref ?? '');
  const colon = text.indexOf(':');
  const kind = colon === -1 ? '' : text.slice(0, colon);
  const target = colon === -1 ? '' : text.slice(colon + 1);
  if (!factId || !target || !EVIDENCE_DELETABLE_KINDS.includes(kind) || (kind === 'superseded' && !/^\d+$/.test(target))) {
    throw new ProfileAdminError('请选择可以删除的证据引用。', 400);
  }
  const fact = requireEvidenceVersion(db, namespace, factId, evidenceVersion);
  const before = fact;
  const payload = fact.structured_payload && typeof fact.structured_payload === 'object' ? { ...fact.structured_payload } : {};
  let events = normalizeList(fact.source_event_ids);
  let outputs = normalizeList(fact.source_memory_output_ids);
  let activeOutputs = normalizeList(fact.active_source_memory_output_ids);
  if (kind === 'event') {
    if (!events.includes(target)) throw new ProfileAdminError('证据不存在。', 400);
    events = events.filter(item => item !== target);
  } else if (kind === 'memory_output') {
    if (!outputs.includes(target) && !activeOutputs.includes(target)) throw new ProfileAdminError('证据不存在。', 400);
    outputs = outputs.filter(item => item !== target);
    activeOutputs = activeOutputs.filter(item => item !== target);
  } else {
    const chain = Array.isArray(payload['superseded']) ? [...payload['superseded'] as unknown[]] : [];
    const index = Number.parseInt(target, 10);
    if (index < 0 || index >= chain.length) throw new ProfileAdminError('证据不存在。', 400);
    chain.splice(index, 1);
    payload['superseded'] = chain;
  }
  // The worker can be deciding on a newer version of an existing output. Pin this unlink to
  // the version the user just confirmed; a rescheduled run must not restore that association.
  if (kind !== 'superseded' && fact.active_source_memory_output_ids.length) {
    db.run(`INSERT OR IGNORE INTO profile_evidence_unlinks (output_id, source_fingerprint, fact_id, ref)
      SELECT id, source_fingerprint, ?, ? FROM session_memory_outputs WHERE user_id = ?
        AND id IN (SELECT value FROM json_each(?))`,
      [factId, ref, canonicalProfileUserId(namespace), jsonText(kind === 'event' ? fact.active_source_memory_output_ids : [target])]);
  }
  const now = utcNowSeconds();
  const withdrawn = kind === 'memory_output' && fact.memory_pipeline_managed && fact.status === 'active'
    && fact.active_source_memory_output_ids.includes(target) && !activeOutputs.length;
  db.run(
    `UPDATE profile_facts SET structured_payload = ?, source_event_ids = ?, source_memory_output_ids = ?,
       active_source_memory_output_ids = ?, status = ?, injectable = ?, updated_at = ? WHERE id = ?`,
    [jsonText(payload), jsonText(events), jsonText(outputs), jsonText(activeOutputs),
      withdrawn ? 'outdated' : fact.status, withdrawn ? 0 : fact.injectable, now, factId],
  );
  const after = requireFact(db, namespace, factId);
  insertAudit(db, { userId: namespace, action: 'unlink_profile_evidence', objectType: 'user_profile_facts', objectId: factId, beforeState: before, afterState: { ...after, removed_evidence: ref }, now });
  return { fact_id: factId, removed: ref, evidence_count: events.length, status: after.status };
}

export function deleteMemoryChunk(db: Db, namespace: string, chunkId: string): MemoryChunkRow {
  try {
    return hardDeleteMemoryChunk(db, namespace, chunkId);
  } catch (error) {
    if ((error as Error).message === 'Memory chunk not found.') throw new ProfileAdminError('记忆片段不存在。', 404);
    throw error;
  }
}

export { numericUserId };
