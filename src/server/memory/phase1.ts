/** Phase-1：把一个学习会话压缩成候选长期记忆（资格门、采集、模型、归一化、落库）。 */
import { envInt } from '@/server/config';
import type { Db } from '@/server/db';
import { parseMessageContent } from '@/server/chat/store';
import type { MemoryCompletion } from './completion';
import { normalizeStageOneOutput } from './consolidation';
import { canonicalProfileUserId, profileSessionId } from './namespaces';
import { STAGE_ONE_INPUT, STAGE_ONE_SYSTEM } from './prompts';
import {
  bindPhase1JobSource, claimPhase1Job, completePhase1JobUpToDate, enqueuePhase1Job,
  failPhase1Job, finishPhase1Job, getSessionMemoryOutput, heartbeatPhase1Job,
  listSessionMemoryJobs, type ClaimResult, type FinishPhase1Input,
} from './jobs';
import { listLearningEvents } from './repository';
import {
  canonicalJson, isoSeconds, jsonDecode, jsonText, parseUtc, redactUntrustedText,
  renderPrompt, sha256Hex, utcNowSeconds,
} from './text';

export interface LearningSourceEvidence {
  source_id: string;
  kind: string;
  [key: string]: unknown;
}

export interface SessionLearningSource {
  source_session_id: string;
  user_id: string;
  course_profile_id: string | null;
  session: { id: string; title: string; module: string | null; is_active: boolean; started_at: string; ended_at: string };
  source_cursor: number;
  source_updated_at: string;
  evidence: LearningSourceEvidence[];
  evidence_ids: string[];
  source_fingerprint: string;
  input_watermark: string;
}

interface ChatSessionRow {
  id: string;
  title: string | null;
  created_at: number;
  updated_at: number;
  last_used_at: number;
}

function charLength(text: string): number {
  return Array.from(text).length;
}

function readSession(db: Db, sessionId: string): ChatSessionRow | null {
  const row = db.get<Record<string, unknown>>('SELECT id, title, created_at, updated_at, last_used_at FROM sessions WHERE id = ?', [sessionId]);
  if (!row) return null;
  return {
    id: String(row['id']), title: row['title'] === null ? null : String(row['title']),
    created_at: Number(row['created_at'] ?? 0), updated_at: Number(row['updated_at'] ?? 0),
    last_used_at: Number(row['last_used_at'] ?? 0),
  };
}

function toIso(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return isoSeconds(new Date(value));
  return isoSeconds(value);
}

/** 采集有界、只读、已脱敏的会话来源；不复制材料正文，也不写业务表。 */
export function collectSessionLearningSource(
  db: Db,
  profileUserIdValue: string,
  sourceSessionId: string,
  options: { messageLimit?: number; eventLimit?: number; sourceCharBudget?: number } = {},
): SessionLearningSource {
  const rootUserId = canonicalProfileUserId(profileUserIdValue);
  const session = readSession(db, String(sourceSessionId));
  if (!session) throw new Error('Chat session not found.');

  // 每个对话一个 checkpoint；讲解（conversation_id 为空）在所有对话的上下文里，被任一 checkpoint 覆盖即算已覆盖。
  const checkpoints = db.all<Record<string, unknown>>(
    `SELECT c.conversation_id, c.covered_through_message_id, c.checkpoint_text, c.source_hash, c.version, c.updated_at
     FROM context_checkpoints c JOIN conversations v ON v.id = c.conversation_id
     WHERE c.session_id = ? ORDER BY v.position ASC, v.id ASC`, [session.id]);
  const coveredBy = new Map(checkpoints.map(row => [String(row['conversation_id']), Number(row['covered_through_message_id'] ?? 0)]));
  const covered = Math.max(0, ...coveredBy.values());
  const checkpointVersion = checkpoints.reduce((sum, row) => sum + Number(row['version'] ?? 0), 0);

  const messageLimit = Math.max(1, Math.trunc(options.messageLimit ?? 240));
  const messages = db.all<Record<string, unknown>>(
    `SELECT id, conversation_id, role, content, created_at FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT ?`,
    [session.id, messageLimit],
  ).reverse().map(row => ({
    id: Number(row['id']), role: String(row['role'] ?? ''), content: String(row['content'] ?? ''),
    created_at: Number(row['created_at'] ?? 0),
    coveredThrough: typeof row['conversation_id'] === 'string' ? coveredBy.get(row['conversation_id']) ?? 0 : covered,
  }));

  const evidence: LearningSourceEvidence[] = [];
  const evidenceIds = new Set<string>();
  for (const checkpoint of checkpoints) {
    if (!String(checkpoint['checkpoint_text'] ?? '').trim()) continue;
    const evidenceId = `checkpoint:${String(checkpoint['conversation_id'])}:v${Number(checkpoint['version'] ?? 0)}`;
    evidenceIds.add(evidenceId);
    evidence.push({
      source_id: evidenceId, kind: 'chat_context_checkpoint',
      text: redactUntrustedText(checkpoint['checkpoint_text'], 16_000),
      covered_through_message_id: Number(checkpoint['covered_through_message_id'] ?? 0),
      source_hash: checkpoint['source_hash'] === null ? null : String(checkpoint['source_hash']),
      updated_at: toIso(Number(checkpoint['updated_at'] ?? 0)),
    });
  }
  for (const message of messages) {
    const evidenceId = `chat_message:${message.id}`;
    evidenceIds.add(evidenceId);
    evidence.push({
      source_id: evidenceId, kind: 'chat_message', role: message.role,
      text: redactUntrustedText(parseMessageContent(message.content).text, 8000),
      created_at: toIso(message.created_at),
      covered_by_checkpoint: Boolean(message.coveredThrough && message.id <= message.coveredThrough),
    });
  }

  const eventLimit = Math.max(1, Math.trunc(options.eventLimit ?? 240));
  const namespaces = [profileSessionId(1, session.id), rootUserId];
  const learningEvents: Array<Record<string, unknown>> = [];
  const seenEventIds = new Set<string>();
  for (const namespace of namespaces) {
    for (const event of listLearningEvents(db, namespace, eventLimit)) {
      if (String(event.session_id ?? '') !== String(session.id)) continue;
      const eventId = String(event.id ?? '');
      if (!eventId || seenEventIds.has(eventId)) continue;
      seenEventIds.add(eventId);
      const sourceId = `learning_event:${eventId}`;
      evidenceIds.add(sourceId);
      learningEvents.push(event as unknown as Record<string, unknown>);
      evidence.push({
        source_id: sourceId, kind: 'learning_event', event_type: event.event_type,
        subject: event.subject, concept_ids: event.concept_ids ?? [],
        content: redactUntrustedText(jsonText(event.content ?? {}), 6000),
        correctness: event.correctness, difficulty: event.difficulty,
        error_type: event.error_type, created_at: event.created_at,
      });
    }
  }

  const budget = Math.max(8000, Math.trunc(options.sourceCharBudget ?? 160_000));
  const checkpointItems = evidence.filter(item => item.kind === 'chat_context_checkpoint');
  const otherItems = evidence.filter(item => item.kind !== 'chat_context_checkpoint');
  const bounded: LearningSourceEvidence[] = [];
  let usedChars = 0;
  for (const item of checkpointItems) {
    const cost = charLength(canonicalJson(item));
    if (usedChars + cost <= budget) { bounded.push(item); usedChars += cost; }
  }
  const newestFirst: LearningSourceEvidence[] = [];
  for (const item of [...otherItems].reverse()) {
    const cost = charLength(canonicalJson(item));
    if (usedChars + cost > budget) continue;
    newestFirst.push(item);
    usedChars += cost;
  }
  bounded.push(...newestFirst.reverse());
  const finalEvidenceIds = new Set(bounded.map(item => String(item['source_id'] ?? '')).filter(Boolean));

  const cursor = Math.max(...messages.map(message => message.id), covered, 0);
  const timestamps = [
    toIso(session.last_used_at || session.updated_at || session.created_at),
    ...messages.map(message => toIso(message.created_at)),
    ...learningEvents.map(event => String(event['created_at'] ?? '')),
    ...checkpoints.map(checkpoint => toIso(Number(checkpoint['updated_at'] ?? 0))),
  ].filter(Boolean);
  const sourceUpdatedAt = timestamps.length ? timestamps.slice().sort().pop() ?? '' : utcNowSeconds();

  const source: SessionLearningSource = {
    source_session_id: session.id,
    user_id: rootUserId,
    course_profile_id: null,
    session: {
      id: session.id, title: redactUntrustedText(session.title, 300), module: null,
      is_active: false, started_at: toIso(session.created_at), ended_at: '',
    },
    source_cursor: cursor,
    source_updated_at: sourceUpdatedAt,
    evidence: bounded,
    evidence_ids: [...finalEvidenceIds].sort(),
    source_fingerprint: '',
    input_watermark: '',
  };
  const hashable: Record<string, unknown> = { ...source };
  delete hashable['source_fingerprint'];
  delete hashable['input_watermark'];
  source.source_fingerprint = sha256Hex(canonicalJson(hashable));
  source.input_watermark = `${sourceUpdatedAt}:${cursor}:${checkpointVersion}:${learningEvents.length}:${source.source_fingerprint}`;
  return source;
}

export interface ScanOptions { limit?: number; idleMinutes?: number; cursorThreshold?: number }

/** 资格门：会话空闲 ≥30 分钟 / 距上次游标新增 ≥12 条消息（无 ended 标记时以空闲代替）。 */
export function scanEligibleSessions(db: Db, profileUserIdValue: string, options: ScanOptions = {}): string[] {
  const limit = Math.trunc(options.limit ?? 20);
  if (limit <= 0) return [];
  const idleMinutes = Math.max(1, Math.trunc(options.idleMinutes ?? 30));
  const cursorThreshold = Math.max(1, Math.trunc(options.cursorThreshold ?? 12));
  const root = canonicalProfileUserId(profileUserIdValue);
  const cutoffDate = new Date(Date.now() - idleMinutes * 60_000);
  const nowDate = new Date();
  const phase1Jobs = new Map<string, { status: string; next_retry_at: string | null; lease_expires_at: string | null; input_watermark: string | null }>();
  for (const job of listSessionMemoryJobs(db, root)) {
    if (job.kind !== 'phase1' || job.source_session_id === null) continue;
    phase1Jobs.set(job.source_session_id, job);
  }
  const atOrBefore = (value: string | null): boolean => {
    if (!value) return true;
    const parsed = parseUtc(value);
    return parsed ? parsed.getTime() <= nowDate.getTime() : true;
  };
  const eligible: string[] = [];
  const sessions = db.all<Record<string, unknown>>(
    'SELECT id, created_at, updated_at, last_used_at FROM sessions ORDER BY updated_at DESC', []);
  for (const row of sessions) {
    const sessionId = String(row['id']);
    const lastMessage = db.get<{ id: number; created_at: number }>(
      'SELECT id, created_at FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 1', [sessionId]);
    const latestAt = toIso(lastMessage?.created_at ?? Number(row['last_used_at'] ?? row['updated_at'] ?? row['created_at'] ?? 0));
    const previous = getSessionMemoryOutput(db, root, sessionId);
    const lastCursor = previous ? Number(previous.source_cursor ?? 0) : 0;
    const counted = db.get<{ count: number }>(
      'SELECT COUNT(*) AS count FROM chat_messages WHERE session_id = ? AND id > ?', [sessionId, lastCursor]);
    const newMessageCount = Number(counted?.count ?? 0);
    const latestDate = parseUtc(latestAt);
    const idle = Boolean(latestDate && latestDate.getTime() <= cutoffDate.getTime());
    const crossed = newMessageCount >= cursorThreshold;
    const job = phase1Jobs.get(sessionId);
    let needsWork: boolean;
    if (!job) needsWork = true;
    else if (job.status === 'pending') needsWork = true;
    else if (job.status === 'backoff') needsWork = atOrBefore(job.next_retry_at);
    else if (job.status === 'running') needsWork = atOrBefore(job.lease_expires_at);
    else needsWork = false;
    if (needsWork && (idle || crossed)) {
      eligible.push(sessionId);
      if (eligible.length >= limit) break;
    }
  }
  return eligible;
}

export interface ProcessPhase1Options {
  workerId?: string;
  source?: SessionLearningSource;
  completion: MemoryCompletion;
}

export interface Phase1Result {
  outcome: string; reason?: string; job?: unknown; ownership_token?: string;
  job_status?: string; retry_remaining?: number; pending_newer_input?: boolean; output_id?: string | null;
}

export async function processSessionMemoryJob(
  db: Db,
  profileUserIdValue: string,
  sourceSessionId: string,
  options: ProcessPhase1Options,
): Promise<Phase1Result> {
  const rootUserId = canonicalProfileUserId(profileUserIdValue);
  const workerId = options.workerId ?? `memory-phase1-${Math.random().toString(36).slice(2)}`;
  const leaseSeconds = envInt('PROFILE_MEMORY_PHASE1_LEASE_SECONDS', 300, 1, 3600);
  const claim: ClaimResult = claimPhase1Job(db, {
    userId: rootUserId, sourceSessionId, inputWatermark: options.source?.input_watermark ?? null,
    inputFingerprint: options.source?.source_fingerprint ?? null, workerId, leaseSeconds,
    maxConcurrency: envInt('PROFILE_MEMORY_PHASE1_MAX_CONCURRENCY', 4, 1, 64),
    maxRetries: envInt('PROFILE_MEMORY_PHASE1_MAX_RETRIES', 3, 0, 20),
  });
  if (claim.outcome !== 'claimed' || !claim.ownership_token) return claim;
  const token = claim.ownership_token;
  const claimedWatermark = String(claim.job?.claimed_input_watermark ?? '');
  const beatInterval = Math.max(250, Math.min(30_000, (leaseSeconds * 1000) / 3));
  const heartbeat = setInterval(() => { heartbeatPhase1Job(db, rootUserId, sourceSessionId, token, leaseSeconds); }, beatInterval);
  heartbeat.unref();
  try {
    const source = options.source ?? collectSessionLearningSource(db, rootUserId, sourceSessionId);
    const bound = bindPhase1JobSource(db, rootUserId, sourceSessionId, token, source.source_fingerprint);
    if (bound.outcome !== 'bound') return bound;
    if (bound.source_matches_last_success) return completePhase1JobUpToDate(db, rootUserId, sourceSessionId, token, source.source_fingerprint);
    const prompt = renderPrompt(STAGE_ONE_INPUT, { source_json: canonicalJson(source) });
    const result = await options.completion('memoryExtract', {
      system: STAGE_ONE_SYSTEM, messages: [{ role: 'user', content: prompt }],
      maxOutputTokens: envInt('PROFILE_MEMORY_PHASE1_MAX_OUTPUT_TOKENS', 4096, 256, 32_768), json: true,
    });
    if (result.finishReason === 'length') throw new Error('Phase-1 output truncated (finish_reason=length).');
    const output = normalizeStageOneOutput(result.text, source);
    const finish: FinishPhase1Input = {
      userId: rootUserId, sourceSessionId, ownershipToken: token, inputWatermark: claimedWatermark,
      inputFingerprint: source.source_fingerprint, sourceCursor: source.source_cursor,
      sourceUpdatedAt: source.source_updated_at, candidates: output.candidates,
      sessionSummary: output.session_summary, sourceOutcome: output.source_outcome,
      courseProfileId: source.course_profile_id,
    };
    return finishPhase1Job(db, finish);
  } catch (error) {
    return failPhase1Job(db, rootUserId, sourceSessionId, token, (error as Error).message,
      envInt('PROFILE_MEMORY_PHASE1_BACKOFF_SECONDS', 30, 1, 3600));
  } finally {
    clearInterval(heartbeat);
  }
}

export async function runPhase1ForUser(db: Db, profileUserIdValue: string, completion: MemoryCompletion, options: { limit?: number } = {}): Promise<Phase1Result[]> {
  const rootUserId = canonicalProfileUserId(profileUserIdValue);
  const sessionIds = scanEligibleSessions(db, rootUserId, { limit: options.limit ?? 20 });
  if (!sessionIds.length) return [];
  const existing = new Set(listSessionMemoryJobs(db, rootUserId)
    .filter(job => job.kind === 'phase1' && job.source_session_id !== null)
    .map(job => job.source_session_id as string));
  for (const sessionId of sessionIds) if (!existing.has(sessionId)) enqueuePhase1Job(db, rootUserId, sessionId, 'eligibility_scan');
  const results: Phase1Result[] = [];
  for (const sessionId of sessionIds) results.push(await processSessionMemoryJob(db, rootUserId, sessionId, { completion }));
  return results;
}

export { jsonDecode };
