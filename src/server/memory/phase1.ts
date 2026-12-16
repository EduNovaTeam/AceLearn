/** Phase-1：把一个学习会话压缩成候选长期记忆（资格门、采集、模型、归一化、落库）。 */
import { envInt } from '@/server/config';
import type { Db } from '@/server/db';
import { parseMessageContent } from '@/server/chat/store';
import { MemoryModelUnavailableError, memoryPaused, runMemoryCompletion, type MemoryCompletion, type MemoryExecution } from './completion';
import { normalizeStageOneOutput } from './consolidation';
import { canonicalProfileUserId, profileSessionId } from './namespaces';
import { STAGE_ONE_INPUT, STAGE_ONE_SYSTEM } from './prompts';
import {
  bindPhase1JobSource, claimPhase1Job, completePhase1JobUpToDate,
  failPhase1Job, finishPhase1Job, heartbeatPhase1Job, pauseMemoryJob, type ClaimResult, type FinishPhase1Input,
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

interface TimedEvidence {
  item: LearningSourceEvidence;
  time: number;
  messageId: number;
}

/** 大消息的 JSON 转义也计入预算，避免跳过最新一条后仍推进游标。 */
function fitEvidence(item: LearningSourceEvidence, budget: number): number {
  const cost = Array.from(jsonText(item)).length;
  if (cost <= budget) return cost;
  const field = item.kind === 'learning_event' ? 'content' : 'text';
  const text = String(item[field]);
  const available = budget - cost + Array.from(jsonText(text)).length - 2;
  if (available <= 0) return 0;
  let used = 0, end = 0;
  for (const char of text) {
    const size = char < ' ' ? jsonText(char).length - 2 : char === '"' || char === '\\' ? 2 : 1;
    if (used + size > available) break;
    used += size;
    end += char.length;
  }
  if (!end) return 0;
  item[field] = text.slice(0, end);
  return budget - available + used;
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

  // 摘要来源经过页码、分支和讲解替换筛选，截止 ID 不能证明单条原文被覆盖。两类证据独立提供。
  const checkpoints = db.all<Record<string, unknown>>(
    `SELECT c.conversation_id, c.covered_through_message_id, c.checkpoint_text, c.source_hash, c.version, c.updated_at
     FROM context_checkpoints c JOIN conversations v ON v.id = c.conversation_id
     WHERE c.session_id = ? ORDER BY v.position ASC, v.id ASC`, [session.id]);
  const checkpointVersion = checkpoints.reduce((sum, row) => sum + Number(row['version'] ?? 0), 0);

  const messageLimit = Math.max(1, Math.trunc(options.messageLimit ?? 240));
  const messages = db.all<Record<string, unknown>>(
    `SELECT id, role, content, created_at FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT ?`,
    [session.id, messageLimit],
  ).map(row => ({
    id: Number(row['id']), role: String(row['role'] ?? ''), content: String(row['content'] ?? ''),
    created_at: Number(row['created_at'] ?? 0),
  }));

  const evidence: TimedEvidence[] = [];
  for (const message of messages) {
    const text = redactUntrustedText(parseMessageContent(message.content).text, 8000);
    if (!text.trim()) continue;
    evidence.push({
      time: message.created_at, messageId: message.id,
      item: {
        source_id: `chat_message:${message.id}`, kind: 'chat_message', role: message.role, text,
        created_at: toIso(message.created_at),
      },
    });
  }
  const latestMessage = evidence[0];
  const eventLimit = Math.max(1, Math.trunc(options.eventLimit ?? 240));
  let eventCount = 0;
  for (const namespace of [profileSessionId(1, session.id), rootUserId]) {
    for (const event of listLearningEvents(db, namespace, eventLimit)) {
      if (event.session_id !== session.id) continue;
      const messageId = Number(event.source_message_id?.match(/^chat_message:(\d+)$/)?.[1] ?? 0);
      eventCount++;
      evidence.push({
        time: parseUtc(event.created_at)?.getTime() ?? 0, messageId,
        item: {
          source_id: `learning_event:${event.id}`, kind: 'learning_event', event_type: event.event_type,
          subject: event.subject, concept_ids: event.concept_ids,
          content: redactUntrustedText(jsonText(event.content), 6000),
          correctness: event.correctness, difficulty: event.difficulty,
          error_type: event.error_type, created_at: event.created_at,
        },
      });
    }
  }
  for (const checkpoint of checkpoints) {
    if (!String(checkpoint['checkpoint_text'] ?? '').trim()) continue;
    const time = Number(checkpoint['updated_at'] ?? 0);
    evidence.push({
      time, messageId: 0,
      item: {
        source_id: `checkpoint:${String(checkpoint['conversation_id'])}:v${Number(checkpoint['version'] ?? 0)}`,
        kind: 'chat_context_checkpoint', text: redactUntrustedText(checkpoint['checkpoint_text'], 16_000),
        covered_through_message_id: Number(checkpoint['covered_through_message_id'] ?? 0),
        source_hash: checkpoint['source_hash'] === null ? null : String(checkpoint['source_hash']), updated_at: toIso(time),
      },
    });
  }

  // 事件时间只有秒精度：同秒用对应消息 id 排序，保留查询时的倒序作为最后的平局裁决。
  evidence.sort((a, b) => Math.floor(b.time / 1000) - Math.floor(a.time / 1000) || b.messageId - a.messageId);
  let remaining = Math.max(8000, Math.trunc(options.sourceCharBudget ?? 160_000));
  const newestEvent = evidence.find(entry => entry.item.kind === 'learning_event');
  const reserved = new Set<TimedEvidence>();
  // 较长的回答、较晚生成的 checkpoint 都不能挤掉最新提问及对应学习事件。
  if (latestMessage) reserved.add(latestMessage);
  if (newestEvent) {
    reserved.add(newestEvent);
    const question = evidence.find(entry => entry.item.kind === 'chat_message' && entry.messageId === newestEvent.messageId);
    if (question) reserved.add(question);
  }
  let count = reserved.size;
  for (const entry of reserved) {
    const cost = fitEvidence(entry.item, Math.floor(remaining / count));
    if (!cost) reserved.delete(entry);
    remaining -= cost;
    count--;
  }
  const bounded: LearningSourceEvidence[] = [];
  let cursor = 0;
  for (const entry of evidence) {
    if (!reserved.has(entry)) {
      if (remaining <= 0) continue;
      const cost = Array.from(jsonText(entry.item)).length;
      if (cost > remaining) continue;
      remaining -= cost;
    }
    bounded.push(entry.item);
    if (entry.item.kind === 'chat_message') cursor = Math.max(cursor, entry.messageId);
  }
  bounded.reverse();
  const sourceUpdatedAt = toIso(evidence[0]?.time ?? session.last_used_at);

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
    evidence_ids: bounded.map(item => item.source_id).sort(),
    source_fingerprint: '',
    input_watermark: '',
  };
  const hashable: Record<string, unknown> = { ...source };
  delete hashable['source_fingerprint'];
  delete hashable['input_watermark'];
  source.source_fingerprint = sha256Hex(canonicalJson(hashable));
  source.input_watermark = `${sourceUpdatedAt}:${cursor}:${checkpointVersion}:${eventCount}:${source.source_fingerprint}`;
  return source;
}

const HAS_MESSAGE_TEXT = `trim(CASE WHEN json_valid(m.content) THEN COALESCE(json_extract(m.content, '$.text'), '')
  ELSE m.content END, ' ' || char(9, 10, 13)) <> ''`;

/** 关闭最后一个有内容的对话后，空课件不再能领取提取作业。保留历史产物与尚在租期内的执行者。 */
export function pruneEmptyExtractions(db: Db): void {
  db.run(`DELETE FROM memory_jobs WHERE kind = 'phase1' AND (
    NOT EXISTS (SELECT 1 FROM sessions WHERE id = memory_jobs.source_session_id)
    OR ((status IN ('pending', 'backoff') OR (status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)))
      AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = memory_jobs.source_session_id AND ${HAS_MESSAGE_TEXT})))`,
    [utcNowSeconds()]);
}

export interface ScanOptions { limit?: number; idleMinutes?: number; cursorThreshold?: number }

/** 资格门：会话空闲 ≥30 分钟 / 距上次游标新增 ≥12 条消息（无 ended 标记时以空闲代替）。 */
export function scanEligibleSessions(db: Db, profileUserIdValue: string, options: ScanOptions = {}): string[] {
  const limit = Math.trunc(options.limit ?? 20);
  if (limit <= 0) return [];
  const idleMinutes = Math.max(1, Math.trunc(options.idleMinutes ?? 30));
  const cursorThreshold = Math.max(1, Math.trunc(options.cursorThreshold ?? 12));
  const root = canonicalProfileUserId(profileUserIdValue);
  const cutoff = Date.now() - idleMinutes * 60_000;
  const now = utcNowSeconds();
  // 只看真实消息：单独打开课件、最后访问时间、空的流式回答都不是提取依据。
  return db.all<{ id: string }>(
    `SELECT s.id FROM sessions s
     JOIN chat_messages latest ON latest.id = (
       SELECT m.id FROM chat_messages m WHERE m.session_id = s.id
         AND ${HAS_MESSAGE_TEXT}
       ORDER BY m.id DESC LIMIT 1)
     LEFT JOIN memory_jobs j ON j.kind = 'phase1' AND j.user_id = ? AND j.job_key = s.id
     WHERE (j.status IS NULL OR j.status = 'pending'
       OR (j.status = 'backoff' AND (j.next_retry_at IS NULL OR j.next_retry_at <= ?))
       OR (j.status = 'running' AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ?))
       OR (j.status = 'succeeded' AND latest.id > j.last_success_cursor))
       AND (latest.created_at <= ? OR EXISTS (
         SELECT 1 FROM chat_messages m WHERE m.session_id = s.id AND m.id > COALESCE(j.last_success_cursor, 0)
          AND m.id <= latest.id LIMIT 1 OFFSET ?))
     ORDER BY s.updated_at DESC, s.id LIMIT ?`,
    [root, now, now, cutoff, cursorThreshold - 1, limit],
  ).map(row => row.id);
}

export interface ProcessPhase1Options extends MemoryExecution {
  workerId?: string;
  source?: SessionLearningSource;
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
  if (memoryPaused(options)) return { outcome: 'paused' };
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
    if (bound.source_matches_last_success || !source.evidence.some(item => item.kind === 'chat_message')) {
      return completePhase1JobUpToDate(db, rootUserId, sourceSessionId, token, source.source_fingerprint, source.source_cursor);
    }
    const prompt = renderPrompt(STAGE_ONE_INPUT, { source_json: canonicalJson(source) });
    const result = await runMemoryCompletion(options, 'memoryExtract', {
      system: STAGE_ONE_SYSTEM, messages: [{ role: 'user', content: prompt }],
      maxOutputTokens: envInt('PROFILE_MEMORY_PHASE1_MAX_OUTPUT_TOKENS', 4096, 256, 32_768), json: true,
    });
    if (memoryPaused(options)) return pauseMemoryJob(db, 'phase1', rootUserId, sourceSessionId, token);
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
    if (memoryPaused(options) || error instanceof MemoryModelUnavailableError) {
      return pauseMemoryJob(db, 'phase1', rootUserId, sourceSessionId, token);
    }
    return failPhase1Job(db, rootUserId, sourceSessionId, token, (error as Error).message,
      envInt('PROFILE_MEMORY_PHASE1_BACKOFF_SECONDS', 30, 1, 3600));
  } finally {
    clearInterval(heartbeat);
  }
}

export async function runPhase1ForUser(
  db: Db, profileUserIdValue: string, completion: MemoryCompletion,
  options: Omit<MemoryExecution, 'completion'> & { limit?: number } = {},
): Promise<Phase1Result[]> {
  const rootUserId = canonicalProfileUserId(profileUserIdValue);
  const execution = { ...options, completion };
  const results: Phase1Result[] = [];
  for (const sessionId of scanEligibleSessions(db, rootUserId, { limit: options.limit ?? 20 })) {
    if (memoryPaused(execution)) break;
    results.push(await processSessionMemoryJob(db, rootUserId, sessionId, execution));
  }
  return results;
}

export { jsonDecode };
