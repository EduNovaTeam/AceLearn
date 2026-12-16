/** 两阶段作业、会话输出、Phase-2 入选快照与合并提交。 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Db } from '@/server/db';
import {
  AUTOMATIC_DURABLE_FACT_TYPES, AUTHORITATIVE_PROFILE_PAYLOAD_KEYS, ownEntry, slotKeyForFact,
} from './catalog';
import { isProtectedProfileFact, type PlannedOperation } from './consolidation';
import {
  decodeFact, decodeJob, decodeSessionOutput, enqueuePhase2Job, getMemorySummary, insertAudit,
  listProfileFacts, upsertProfileFact, writeSummary, type FactRow, type MemoryJobRow, type SessionMemoryOutputRow,
} from './repository';
import {
  canonicalJson, jsonDecode, jsonText, normalizeList, parseUtc, sha256Hex,
  uniqueSorted, utcNowMicros, utcNowSeconds,
} from './text';

export function phase1EnqueueWatermark(hint?: string | null): string {
  return `${utcNowMicros()}:${randomUUID()}:${String(hint ?? '').slice(0, 200)}`;
}

export interface ClaimResult {
  outcome: string;
  job?: MemoryJobRow;
  ownership_token?: string;
  claimed_input_watermark?: string;
  reason?: string;
}

export function enqueuePhase1Job(db: Db, userId: string, sourceSessionId: string, inputWatermark?: string | null): MemoryJobRow {
  const now = utcNowSeconds();
  const key = String(sourceSessionId);
  db.run(
    `INSERT INTO memory_jobs
      (kind, user_id, job_key, source_session_id, status, last_outcome, retry_remaining, input_watermark, input_generation, created_at, updated_at)
     VALUES ('phase1', ?, ?, ?, 'pending', NULL, 3, ?, 1, ?, ?)
     ON CONFLICT (kind, user_id, job_key) DO UPDATE SET
       status = CASE WHEN memory_jobs.status = 'running' THEN memory_jobs.status ELSE 'pending' END,
       input_watermark = excluded.input_watermark, input_fingerprint = NULL,
       input_generation = memory_jobs.input_generation + 1, retry_remaining = 3,
       next_retry_at = NULL, last_error = NULL, updated_at = excluded.updated_at`,
    [userId, key, key, phase1EnqueueWatermark(inputWatermark), now, now],
  );
  return decodeJob(db.get<Record<string, unknown>>(
    "SELECT * FROM memory_jobs WHERE kind = 'phase1' AND user_id = ? AND job_key = ?", [userId, key]) ?? {});
}

export interface ClaimPhase1Input {
  userId: string; sourceSessionId: string; inputWatermark?: string | null;
  inputFingerprint?: string | null; workerId: string; leaseSeconds?: number;
  maxConcurrency?: number; maxRetries?: number;
}

export function claimPhase1Job(db: Db, input: ClaimPhase1Input): ClaimResult {
  return db.transaction(() => {
    const leaseSeconds = Math.max(1, Math.trunc(input.leaseSeconds ?? 300));
    const maxConcurrency = Math.max(1, Math.trunc(input.maxConcurrency ?? 4));
    const maxRetries = Math.max(0, Math.trunc(input.maxRetries ?? 3));
    const nowDate = new Date(Math.floor(Date.now() / 1000) * 1000);
    const now = utcNowSeconds(nowDate);
    const lease = utcNowSeconds(new Date(nowDate.getTime() + leaseSeconds * 1000));
    const key = String(input.sourceSessionId);
    // 会话可能在扫描后、排在它前面的提取请求期间被关闭。
    if (!db.get('SELECT 1 FROM sessions WHERE id = ?', [key])) return { outcome: 'skipped', reason: 'session_missing' };
    let job = readJob(db, 'phase1', input.userId, key);
    if (!job) {
      db.run(
        `INSERT INTO memory_jobs (kind, user_id, job_key, source_session_id, status, retry_remaining, input_watermark, input_fingerprint, input_generation, created_at, updated_at)
         VALUES ('phase1', ?, ?, ?, 'pending', ?, ?, ?, 1, ?, ?)`,
        [input.userId, key, key, maxRetries, input.inputWatermark || phase1EnqueueWatermark('claim'), input.inputFingerprint ?? null, now, now],
      );
      job = readJob(db, 'phase1', input.userId, key);
    } else {
      // 讲解和在途回答写入不会另发学习事件；成功作业仍须识别游标后的消息。
      const advanced = job.status === 'succeeded' && db.get(
        'SELECT 1 FROM chat_messages WHERE session_id = ? AND id > ? LIMIT 1', [key, job.last_success_cursor]);
      const incoming = input.inputWatermark || (advanced ? phase1EnqueueWatermark('new_messages') : '');
      const terminal = ['succeeded', 'backoff', 'exhausted', 'failed'].includes(job.status);
      if (incoming && incoming !== String(job.input_watermark ?? '') && terminal) {
        db.run(
          `UPDATE memory_jobs SET status = CASE WHEN status = 'running' THEN status ELSE 'pending' END,
             input_watermark = ?, input_fingerprint = ?, input_generation = input_generation + 1,
             retry_remaining = ?, next_retry_at = NULL, last_error = NULL, updated_at = ?
           WHERE kind = 'phase1' AND user_id = ? AND job_key = ?`,
          [incoming, input.inputFingerprint ?? null, maxRetries, now, input.userId, key],
        );
        job = readJob(db, 'phase1', input.userId, key);
      }
    }
    if (!job) throw new Error('Phase-1 job could not be materialised.');
    const leaseAt = parseUtc(job.lease_expires_at);
    if (job.status === 'running' && leaseAt && leaseAt.getTime() > nowDate.getTime()) return { outcome: 'running', job };
    if (input.inputFingerprint && job.status !== 'running'
      && String(job.last_success_fingerprint ?? '') === String(input.inputFingerprint)) {
      db.run(
        `UPDATE memory_jobs SET status = 'succeeded', last_outcome = 'up_to_date', worker_id = NULL, ownership_token = NULL,
           finished_at = ?, lease_expires_at = NULL, next_retry_at = NULL, retry_remaining = ?, last_error = NULL,
           last_success_watermark = input_watermark, input_fingerprint = ?, updated_at = ?
         WHERE kind = 'phase1' AND user_id = ? AND job_key = ?`,
        [now, maxRetries, input.inputFingerprint, now, input.userId, key],
      );
      return { outcome: 'up_to_date', job: readJob(db, 'phase1', input.userId, key) ?? job };
    }
    if (job.last_success_watermark === job.input_watermark
      && (!job.input_fingerprint || job.last_success_fingerprint === job.input_fingerprint)) {
      db.run(
        `UPDATE memory_jobs SET status = 'succeeded', last_outcome = 'up_to_date', worker_id = NULL, ownership_token = NULL,
           finished_at = ?, lease_expires_at = NULL, next_retry_at = NULL, retry_remaining = ?, last_error = NULL, updated_at = ?
         WHERE kind = 'phase1' AND user_id = ? AND job_key = ?`,
        [now, maxRetries, now, input.userId, key],
      );
      return { outcome: 'up_to_date', job: readJob(db, 'phase1', input.userId, key) ?? job };
    }
    if (job.retry_remaining <= 0) return { outcome: 'exhausted', job };
    const retryAt = parseUtc(job.next_retry_at);
    if (retryAt && retryAt.getTime() > nowDate.getTime()) return { outcome: 'backoff', job };
    const running = db.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM memory_jobs WHERE kind = 'phase1' AND status = 'running' AND lease_expires_at > ?", [now]);
    if (Number(running?.count ?? 0) >= maxConcurrency) return { outcome: 'running', reason: 'global_concurrency_limit', job };
    const token = randomUUID();
    db.run(
      `UPDATE memory_jobs SET status = 'running', last_outcome = 'claimed', worker_id = ?, ownership_token = ?,
         started_at = ?, finished_at = NULL, lease_expires_at = ?, next_retry_at = NULL,
         claimed_input_generation = ?, claimed_input_watermark = ?, claimed_input_fingerprint = ?, updated_at = ?
       WHERE kind = 'phase1' AND user_id = ? AND job_key = ?`,
      [input.workerId, token, now, lease, job.input_generation, job.input_watermark ?? '', job.input_fingerprint ?? null, now, input.userId, key],
    );
    return { outcome: 'claimed', ownership_token: token, job: readJob(db, 'phase1', input.userId, key) ?? job };
  });
}

function readJob(db: Db, kind: string, userId: string, jobKey: string): MemoryJobRow | null {
  const row = db.get<Record<string, unknown>>(
    'SELECT * FROM memory_jobs WHERE kind = ? AND user_id = ? AND job_key = ?', [kind, userId, jobKey]);
  return row ? decodeJob(row) : null;
}

export function bindPhase1JobSource(db: Db, userId: string, sourceSessionId: string, ownershipToken: string, sourceFingerprint: string): {
  outcome: string; reason?: string; claimed_input_generation?: number; claimed_input_watermark?: string; source_matches_last_success?: boolean;
} {
  const now = utcNowSeconds();
  return db.transaction(() => {
    const key = String(sourceSessionId);
    const job = db.get<Record<string, unknown>>(
      "SELECT * FROM memory_jobs WHERE kind = 'phase1' AND user_id = ? AND job_key = ? AND status = 'running' AND ownership_token = ?",
      [userId, key, ownershipToken],
    );
    if (!job) return { outcome: 'failed', reason: 'ownership_lost' };
    const decoded = decodeJob(job);
    db.run(
      `UPDATE memory_jobs SET claimed_input_fingerprint = ?,
         input_fingerprint = CASE WHEN input_generation = claimed_input_generation THEN ? ELSE input_fingerprint END,
         updated_at = ? WHERE kind = 'phase1' AND user_id = ? AND job_key = ? AND ownership_token = ?`,
      [sourceFingerprint, sourceFingerprint, now, userId, key, ownershipToken],
    );
    return {
      outcome: 'bound',
      claimed_input_generation: decoded.claimed_input_generation ?? 0,
      claimed_input_watermark: String(decoded.claimed_input_watermark ?? ''),
      source_matches_last_success: Boolean(decoded.last_success_fingerprint && String(decoded.last_success_fingerprint) === String(sourceFingerprint)),
    };
  });
}

export function heartbeatPhase1Job(db: Db, userId: string, sourceSessionId: string, ownershipToken: string, leaseSeconds = 300): boolean {
  const nowDate = new Date(Math.floor(Date.now() / 1000) * 1000);
  const lease = utcNowSeconds(new Date(nowDate.getTime() + Math.max(1, leaseSeconds) * 1000));
  return db.run(
    `UPDATE memory_jobs SET lease_expires_at = ?, updated_at = ?
     WHERE kind = 'phase1' AND user_id = ? AND job_key = ? AND status = 'running' AND ownership_token = ?`,
    [lease, utcNowSeconds(), userId, String(sourceSessionId), ownershipToken],
  ).changes === 1;
}

export function completePhase1JobUpToDate(
  db: Db, userId: string, sourceSessionId: string, ownershipToken: string, sourceFingerprint: string, sourceCursor: number,
): { outcome: string; reason?: string; pending_newer_input?: boolean } {
  const now = utcNowSeconds();
  return db.transaction(() => {
    const key = String(sourceSessionId);
    const row = db.get<Record<string, unknown>>(
      "SELECT * FROM memory_jobs WHERE kind = 'phase1' AND user_id = ? AND job_key = ? AND status = 'running' AND ownership_token = ?",
      [userId, key, ownershipToken],
    );
    if (!row) return { outcome: 'failed', reason: 'ownership_lost' };
    const job = decodeJob(row);
    const hasNewerInput = job.input_generation > (job.claimed_input_generation ?? 0);
    db.run(
      `UPDATE memory_jobs SET status = ?, last_outcome = 'up_to_date', worker_id = NULL, ownership_token = NULL,
         finished_at = ?, lease_expires_at = NULL, next_retry_at = NULL, retry_remaining = 3, last_error = NULL,
         last_success_watermark = ?, last_success_fingerprint = ?, last_success_cursor = ?, last_success_at = ?,
         claimed_input_generation = NULL, claimed_input_watermark = NULL, claimed_input_fingerprint = NULL, updated_at = ?
       WHERE kind = 'phase1' AND user_id = ? AND job_key = ?`,
      [hasNewerInput ? 'pending' : 'succeeded', now, String(job.claimed_input_watermark ?? ''), sourceFingerprint, sourceCursor, now, now, userId, key],
    );
    return { outcome: 'up_to_date', pending_newer_input: hasNewerInput };
  });
}

export interface FinishPhase1Input {
  userId: string; sourceSessionId: string; ownershipToken: string; inputWatermark: string;
  inputFingerprint: string; sourceCursor: number; sourceUpdatedAt: string; candidates: unknown[];
  sessionSummary: string; sourceOutcome: string; courseProfileId?: string | null;
}

export function finishPhase1Job(db: Db, input: FinishPhase1Input): { outcome: string; reason?: string; output_id?: string | null; pending_newer_input?: boolean } {
  const now = utcNowSeconds();
  const phase2Watermark = `${utcNowMicros()}:${input.sourceSessionId}:${input.inputFingerprint}`;
  const key = String(input.sourceSessionId);
  const outcome = input.candidates.length || input.sessionSummary.trim() ? 'succeeded' : 'succeeded_no_output';
  return db.transaction(() => {
    const row = db.get<Record<string, unknown>>(
      "SELECT * FROM memory_jobs WHERE kind = 'phase1' AND user_id = ? AND job_key = ? AND status = 'running' AND ownership_token = ?",
      [input.userId, key, input.ownershipToken],
    );
    if (!row) return { outcome: 'failed', reason: 'ownership_lost' };
    const job = decodeJob(row);
    const claimedWatermark = String(job.claimed_input_watermark || job.input_watermark || '');
    const claimedGeneration = job.claimed_input_generation ?? job.input_generation;
    const hasNewerInput = job.input_generation > claimedGeneration;
    const priorRow = db.get<Record<string, unknown>>(
      'SELECT * FROM session_memory_outputs WHERE user_id = ? AND source_session_id = ?', [input.userId, key]);
    const prior = priorRow ? decodeSessionOutput(priorRow) : null;
    const outputId = prior?.id ?? randomUUID();
    if (outcome === 'succeeded_no_output') {
      if (prior) db.run('DELETE FROM session_memory_outputs WHERE id = ?', [outputId]);
    } else {
      db.run(
        `INSERT INTO session_memory_outputs
          (id, user_id, source_session_id, course_profile_id, source_cursor, source_fingerprint,
           source_updated_at, candidates_json, session_summary, source_outcome, outcome, generated_at,
           usage_count, last_usage, selected_for_phase2, selected_source_fingerprint)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, NULL)
         ON CONFLICT (user_id, source_session_id) DO UPDATE SET
           course_profile_id = excluded.course_profile_id, source_cursor = excluded.source_cursor,
           source_fingerprint = excluded.source_fingerprint, source_updated_at = excluded.source_updated_at,
           candidates_json = excluded.candidates_json, session_summary = excluded.session_summary,
           source_outcome = excluded.source_outcome, outcome = excluded.outcome, generated_at = excluded.generated_at`,
        [outputId, input.userId, key, input.courseProfileId ?? null, Math.trunc(input.sourceCursor),
          input.inputFingerprint, input.sourceUpdatedAt, jsonText(input.candidates), input.sessionSummary.trim(),
          input.sourceOutcome, outcome, now],
      );
    }
    db.run(
      `UPDATE memory_jobs SET status = ?, last_outcome = ?, worker_id = NULL, ownership_token = NULL,
         finished_at = ?, lease_expires_at = NULL, next_retry_at = NULL, last_error = NULL, retry_remaining = 3,
         last_success_watermark = ?, last_success_fingerprint = ?, last_success_cursor = ?, last_success_at = ?,
         input_fingerprint = CASE WHEN input_generation = ? THEN ? ELSE input_fingerprint END,
         claimed_input_generation = NULL, claimed_input_watermark = NULL, claimed_input_fingerprint = NULL, updated_at = ?
       WHERE kind = 'phase1' AND user_id = ? AND job_key = ?`,
      [hasNewerInput ? 'pending' : 'succeeded', outcome, now, claimedWatermark, input.inputFingerprint,
        Math.trunc(input.sourceCursor), now, claimedGeneration, input.inputFingerprint, now, input.userId, key],
    );
    if (prior !== null || outcome === 'succeeded') enqueuePhase2Job(db, input.userId, phase2Watermark);
    return { outcome, output_id: outcome === 'succeeded' ? outputId : null, pending_newer_input: hasNewerInput };
  });
}

export function failPhase1Job(db: Db, userId: string, sourceSessionId: string, ownershipToken: string, error: string, backoffSeconds = 30): {
  outcome: string; reason?: string; job_status?: string; retry_remaining?: number; next_retry_at?: string | null; pending_newer_input?: boolean;
} {
  const nowDate = new Date(Math.floor(Date.now() / 1000) * 1000);
  const now = utcNowSeconds(nowDate);
  return db.transaction(() => {
    const key = String(sourceSessionId);
    const row = db.get<Record<string, unknown>>(
      "SELECT * FROM memory_jobs WHERE kind = 'phase1' AND user_id = ? AND job_key = ? AND status = 'running' AND ownership_token = ?",
      [userId, key, ownershipToken],
    );
    if (!row) return { outcome: 'failed', reason: 'ownership_lost' };
    const job = decodeJob(row);
    const claimedGeneration = job.claimed_input_generation ?? job.input_generation;
    const hasNewerInput = job.input_generation > claimedGeneration;
    const remaining = hasNewerInput ? 3 : Math.max(0, job.retry_remaining - 1);
    const status = hasNewerInput ? 'pending' : (remaining === 0 ? 'exhausted' : 'backoff');
    const retryAt = remaining && !hasNewerInput ? utcNowSeconds(new Date(nowDate.getTime() + Math.max(1, backoffSeconds) * 1000)) : null;
    db.run(
      `UPDATE memory_jobs SET status = ?, last_outcome = 'failed', worker_id = NULL, ownership_token = NULL,
         finished_at = ?, lease_expires_at = NULL, next_retry_at = ?, retry_remaining = ?, last_error = ?,
         claimed_input_generation = NULL, claimed_input_watermark = NULL, claimed_input_fingerprint = NULL, updated_at = ?
       WHERE kind = 'phase1' AND user_id = ? AND job_key = ?`,
      [status, now, retryAt, remaining, String(error).slice(0, 1000), now, userId, key],
    );
    return { outcome: 'failed', job_status: status, retry_remaining: remaining, next_retry_at: retryAt, pending_newer_input: hasNewerInput };
  });
}

export function getSessionMemoryOutput(db: Db, userId: string, sourceSessionId: string): SessionMemoryOutputRow | null {
  const row = db.get<Record<string, unknown>>(
    'SELECT * FROM session_memory_outputs WHERE user_id = ? AND source_session_id = ?', [userId, String(sourceSessionId)]);
  return row ? decodeSessionOutput(row) : null;
}

export function listSessionMemoryJobs(db: Db, userId: string): MemoryJobRow[] {
  return db.all<Record<string, unknown>>('SELECT * FROM memory_jobs WHERE user_id = ? ORDER BY kind, job_key', [userId]).map(decodeJob);
}

/** 用户暂停或进程退出不等于模型失败，保留预算和在途新增的输入。 */
export function pauseMemoryJob(db: Db, kind: 'phase1' | 'phase2', userId: string, key: string, token: string): {
  outcome: string; reason?: string;
} {
  return db.transaction(() => {
    const now = utcNowSeconds();
    const result = db.run(
      `UPDATE memory_jobs SET status = 'pending', last_outcome = 'paused', worker_id = NULL, ownership_token = NULL,
         finished_at = ?, lease_expires_at = NULL, claimed_input_generation = NULL,
         claimed_input_watermark = NULL, claimed_input_fingerprint = NULL, updated_at = ?
       WHERE kind = ? AND user_id = ? AND job_key = ? AND status = 'running' AND ownership_token = ?`,
      [now, now, kind, userId, key, token]);
    if (!result.changes) return { outcome: 'failed', reason: 'ownership_lost' };
    if (kind === 'phase2') {
      db.run("UPDATE consolidation_runs SET status = 'paused', completed_at = ? WHERE user_id = ? AND ownership_token = ? AND status = 'running'",
        [now, userId, token]);
    }
    return { outcome: 'paused' };
  });
}

export function listRecoverableJobs(db: Db, limit = 200): MemoryJobRow[] {
  if (limit <= 0) return [];
  const now = utcNowSeconds();
  return db.all<Record<string, unknown>>(
    `SELECT * FROM memory_jobs WHERE retry_remaining > 0 AND (
       status = 'pending' OR (status = 'backoff' AND (next_retry_at IS NULL OR next_retry_at <= ?))
       OR (status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)))
     ORDER BY CASE kind WHEN 'phase1' THEN 0 ELSE 1 END,
              COALESCE(next_retry_at, lease_expires_at, updated_at), user_id, job_key LIMIT ?`,
    [now, now, Math.trunc(limit)],
  ).map(decodeJob);
}

// ---------------------------------------------------------------------------
// Phase-2
// ---------------------------------------------------------------------------
interface Phase2Selection { limit?: number; retentionDays?: number }
export interface ClaimPhase2Input {
  userId: string; workerId: string; leaseSeconds?: number; cooldownSeconds?: number; selection?: Phase2Selection;
}

/** 通知只表示「需要复查」，使用奖励或重复通知本身不重置失败预算。 */
function refreshFailedSelection(db: Db, job: MemoryJobRow, fingerprint: string): boolean {
  if (!job.input_fingerprint) {
    // 老库没有可追溯的失败快照时，首次恢复只绑定当前选择，不重新发放次数。
    db.run("UPDATE memory_jobs SET input_fingerprint = ? WHERE kind = 'phase2' AND user_id = ? AND job_key = ?",
      [fingerprint, job.user_id, job.job_key]);
    return false;
  }
  if (job.input_fingerprint === fingerprint) return false;
  db.run(
    `UPDATE memory_jobs SET status = 'pending', input_fingerprint = ?, retry_remaining = 3,
       next_retry_at = NULL, last_error = NULL, updated_at = ? WHERE kind = 'phase2' AND user_id = ? AND job_key = ?`,
    [fingerprint, utcNowSeconds(), job.user_id, job.job_key]);
  return true;
}

export function claimPhase2Job(db: Db, input: ClaimPhase2Input): ClaimResult {
  return db.transaction(() => {
    const leaseSeconds = Math.max(1, Math.trunc(input.leaseSeconds ?? 300));
    const cooldownSeconds = Math.max(0, Math.trunc(input.cooldownSeconds ?? 0));
    const nowDate = new Date(Math.floor(Date.now() / 1000) * 1000);
    const now = utcNowSeconds(nowDate);
    const lease = utcNowSeconds(new Date(nowDate.getTime() + leaseSeconds * 1000));
    let job = readJob(db, 'phase2', input.userId, input.userId);
    if (!job) {
      db.run("INSERT INTO memory_jobs (kind, user_id, job_key, status, retry_remaining, created_at, updated_at) VALUES ('phase2', ?, ?, 'pending', 3, ?, ?)",
        [input.userId, input.userId, now, now]);
      job = readJob(db, 'phase2', input.userId, input.userId);
    }
    if (!job) throw new Error('Phase-2 job could not be materialised.');
    const leaseAt = parseUtc(job.lease_expires_at);
    if (job.status === 'running' && leaseAt && leaseAt.getTime() > nowDate.getTime()) return { outcome: 'running', job };
    if (job.status === 'running') {
      db.run("UPDATE consolidation_runs SET status = 'failed', failure = 'lease_expired', completed_at = ? WHERE user_id = ? AND ownership_token = ? AND status = 'running'",
        [now, input.userId, job.ownership_token]);
    }
    // 中途暂停、租约过期也可能留下部分重试预算，须按这次真正要处理的选择集复核。
    if (job.retry_remaining < 3) {
      const selected = selectPhase2Inputs(db, input.userId, input.selection);
      if (refreshFailedSelection(db, job, selectionFingerprint(selected.map(outputSnapshot)))) {
        job = readJob(db, 'phase2', input.userId, input.userId)!;
      }
    }
    const retryAt = parseUtc(job.next_retry_at);
    if (retryAt && retryAt.getTime() > nowDate.getTime()) return { outcome: 'backoff', job };
    if (job.retry_remaining <= 0) return { outcome: 'exhausted', job };
    if (job.status === 'succeeded' && job.last_success_watermark === job.input_watermark) return { outcome: 'up_to_date', job };
    if (cooldownSeconds && job.last_success_at) {
      const finished = parseUtc(job.last_success_at);
      if (finished && finished.getTime() + cooldownSeconds * 1000 > nowDate.getTime()) return { outcome: 'up_to_date', reason: 'cooldown', job };
    }
    const token = randomUUID();
    const claimedWatermark = String(job.input_watermark ?? '');
    db.run(
      `UPDATE memory_jobs SET status = 'running', last_outcome = 'claimed', worker_id = ?, ownership_token = ?,
         started_at = ?, finished_at = NULL, lease_expires_at = ?, next_retry_at = NULL, last_error = NULL,
         claimed_input_generation = input_generation, claimed_input_watermark = ?, updated_at = ?
       WHERE kind = 'phase2' AND user_id = ? AND job_key = ?`,
      [input.workerId, token, now, lease, claimedWatermark, now, input.userId, input.userId],
    );
    return { outcome: 'claimed', ownership_token: token, claimed_input_watermark: claimedWatermark, job: readJob(db, 'phase2', input.userId, input.userId) ?? job };
  });
}

export function heartbeatPhase2Job(db: Db, userId: string, ownershipToken: string, leaseSeconds = 300): boolean {
  const nowDate = new Date(Math.floor(Date.now() / 1000) * 1000);
  const lease = utcNowSeconds(new Date(nowDate.getTime() + Math.max(1, leaseSeconds) * 1000));
  return db.run(
    `UPDATE memory_jobs SET lease_expires_at = ?, updated_at = ?
     WHERE kind = 'phase2' AND user_id = ? AND job_key = ? AND status = 'running' AND ownership_token = ?`,
    [lease, utcNowSeconds(), userId, userId, ownershipToken],
  ).changes === 1;
}

export function selectPhase2Inputs(db: Db, userId: string, options: { limit?: number; retentionDays?: number } = {}): SessionMemoryOutputRow[] {
  const limit = Math.trunc(options.limit ?? 32);
  if (limit <= 0) return [];
  const retentionDays = Math.max(0, Math.trunc(options.retentionDays ?? 365));
  const cutoff = utcNowSeconds(new Date(Date.now() - retentionDays * 86_400_000));
  const recentLimit = Math.max(1, Math.trunc((limit * 3) / 4));
  const coldLimit = Math.max(0, limit - recentLimit);
  const recent = db.all<Record<string, unknown>>(
    `SELECT * FROM session_memory_outputs WHERE user_id = ? AND COALESCE(last_usage, source_updated_at) >= ?
     ORDER BY usage_count DESC, COALESCE(last_usage, source_updated_at) DESC, source_updated_at DESC, source_session_id DESC LIMIT ?`,
    [userId, cutoff, recentLimit],
  );
  const rows = [...recent];
  if (coldLimit > 0) {
    rows.push(...db.all<Record<string, unknown>>(
      `SELECT * FROM session_memory_outputs WHERE user_id = ? AND COALESCE(last_usage, source_updated_at) >= ?
       ORDER BY usage_count ASC, COALESCE(last_usage, source_updated_at) ASC, source_updated_at ASC, source_session_id ASC LIMIT ?`,
      [userId, cutoff, coldLimit],
    ));
  }
  const seen = new Set<string>();
  const deduped: SessionMemoryOutputRow[] = [];
  for (const row of rows) {
    const output = decodeSessionOutput(row);
    if (seen.has(output.id)) continue;
    seen.add(output.id);
    deduped.push(output);
  }
  return deduped.sort((a, b) => a.source_session_id.localeCompare(b.source_session_id));
}

export function outputSnapshot(output: SessionMemoryOutputRow): Record<string, unknown> {
  return {
    id: output.id, user_id: output.user_id, source_session_id: output.source_session_id,
    course_profile_id: output.course_profile_id, source_cursor: output.source_cursor,
    source_fingerprint: output.source_fingerprint, source_updated_at: output.source_updated_at,
    candidates_json: output.candidates_json, session_summary: output.session_summary,
    source_outcome: output.source_outcome, outcome: output.outcome, generated_at: output.generated_at,
    usage_count: output.usage_count, last_usage: output.last_usage,
    selected_for_phase2: output.selected_for_phase2, selected_source_fingerprint: output.selected_source_fingerprint,
  };
}

export function selectionFingerprint(rows: ReadonlyArray<Record<string, unknown>>): string {
  return sha256Hex(canonicalJson(rows.map(row => ({
    id: row['id'], source_session_id: row['source_session_id'],
    source_fingerprint: row['source_fingerprint'], source_updated_at: row['source_updated_at'],
  }))));
}

export interface SelectionDiff {
  added: Record<string, unknown>[];
  modified: Array<{ before: Record<string, unknown>; after: Record<string, unknown> }>;
  removed: Record<string, unknown>[];
}

export function selectionDiff(current: ReadonlyArray<Record<string, unknown>>, baseline: ReadonlyArray<Record<string, unknown>>): SelectionDiff {
  const currentById = new Map(current.filter(item => item['id']).map(item => [String(item['id']), item]));
  const baselineById = new Map(baseline.filter(item => item['id']).map(item => [String(item['id']), item]));
  const added = [...currentById.keys()].filter(id => !baselineById.has(id)).sort().map(id => currentById.get(id) as Record<string, unknown>);
  const removed = [...baselineById.keys()].filter(id => !currentById.has(id)).sort().map(id => baselineById.get(id) as Record<string, unknown>);
  const modified: Array<{ before: Record<string, unknown>; after: Record<string, unknown> }> = [];
  for (const id of [...currentById.keys()].filter(key => baselineById.has(key)).sort()) {
    const before = baselineById.get(id) as Record<string, unknown>;
    const after = currentById.get(id) as Record<string, unknown>;
    if (String(before['source_fingerprint'] ?? '') !== String(after['source_fingerprint'] ?? '')
      || String(before['source_updated_at'] ?? '') !== String(after['source_updated_at'] ?? '')) modified.push({ before, after });
  }
  return { added, modified, removed };
}

export function enqueueIfSelectionChanged(db: Db, userId: string, options: { limit?: number; retentionDays?: number } = {}): { outcome: string; selection_diff?: unknown; job?: MemoryJobRow } {
  return db.transaction(() => {
    const job = readJob(db, 'phase2', userId, userId);
    if (job && ['pending', 'running'].includes(job.status)) return { outcome: 'already_enqueued', job };
    const selected = selectPhase2Inputs(db, userId, options);
    const current = selected.map(outputSnapshot);
    if (job && (job.status === 'backoff' || job.status === 'exhausted')) {
      if (!refreshFailedSelection(db, job, selectionFingerprint(current))) return { outcome: job.status, job };
      return { outcome: 'enqueued', job: readJob(db, 'phase2', userId, userId) ?? undefined };
    }
    const baselineRow = db.get<{ id: string }>(
      "SELECT id FROM consolidation_runs WHERE user_id = ? AND status = 'succeeded' ORDER BY completed_at DESC, rowid DESC LIMIT 1", [userId]);
    let diff: SelectionDiff;
    if (!baselineRow) {
      diff = selectionDiff(current, []);
    } else {
      const baseline = db.all<{ output_snapshot: string }>(
        'SELECT output_snapshot FROM selection_snapshots WHERE run_id = ? ORDER BY source_session_id, source_output_id', [baselineRow.id],
      ).map(row => jsonDecode<unknown>(row.output_snapshot, null))
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
      diff = selectionDiff(current, baseline);
    }
    if (!diff.added.length && !diff.modified.length && !diff.removed.length) return { outcome: 'up_to_date', selection_diff: diff };
    enqueuePhase2Job(db, userId, 'selection_changed');
    return { outcome: 'enqueued', selection_diff: diff, job: readJob(db, 'phase2', userId, userId) ?? undefined };
  });
}

export interface BeginRunResult {
  outcome: string; reason?: string; run_id?: string; changed?: boolean;
  selection_fingerprint?: string; input_watermark?: string; baseline_run_id?: string | null;
  selection_diff?: SelectionDiff;
}

export function beginConsolidationRun(db: Db, userId: string, ownershipToken: string, selected: SessionMemoryOutputRow[]): BeginRunResult {
  const now = utcNowSeconds();
  return db.transaction(() => {
    const current = selected.map(outputSnapshot);
    const fingerprint = selectionFingerprint(current);
    const owned = db.get<Record<string, unknown>>(
      "SELECT * FROM memory_jobs WHERE kind = 'phase2' AND user_id = ? AND job_key = ? AND status = 'running' AND ownership_token = ?",
      [userId, userId, ownershipToken]);
    if (!owned) return { outcome: 'failed', reason: 'ownership_lost' };
    const ownedJob = decodeJob(owned);
    db.run(
      `UPDATE memory_jobs SET claimed_input_fingerprint = ?,
         input_fingerprint = CASE WHEN input_generation = claimed_input_generation THEN ? ELSE input_fingerprint END
       WHERE kind = 'phase2' AND user_id = ? AND job_key = ?`, [fingerprint, fingerprint, userId, userId]);
    const watermark = String(ownedJob.claimed_input_watermark ?? '') || selected.map(row => row.source_updated_at).sort().pop() || '';
    const baselineRow = db.get<Record<string, unknown>>(
      "SELECT id, selection_fingerprint FROM consolidation_runs WHERE user_id = ? AND status = 'succeeded' ORDER BY completed_at DESC, rowid DESC LIMIT 1",
      [userId]);
    const baselineRunId = baselineRow ? String(baselineRow['id']) : null;
    let baselineValid = false;
    let baselineSnapshots: Record<string, unknown>[] = [];
    if (baselineRow) {
      const snapshots = db.all<Record<string, unknown>>(
        `SELECT source_output_id, source_session_id, source_fingerprint, source_updated_at,
                output_snapshot, committed_at, is_successful_baseline
         FROM selection_snapshots WHERE run_id = ? ORDER BY source_session_id, source_output_id`,
        [baselineRunId],
      );
      const baselineFingerprint = selectionFingerprint(snapshots.map(row => ({
        id: row['source_output_id'], source_session_id: row['source_session_id'],
        source_fingerprint: row['source_fingerprint'], source_updated_at: row['source_updated_at'],
      })));
      baselineSnapshots = snapshots.map(row => jsonDecode<unknown>(row['output_snapshot'], null))
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
      const summaryExists = Boolean(getMemorySummary(db, userId));
      baselineValid = summaryExists && baselineFingerprint === String(baselineRow['selection_fingerprint'])
        && snapshots.every(row => row['committed_at'] && Number(row['is_successful_baseline']) === 1);
    }
    const diff = selectionDiff(current, baselineSnapshots);
    const changed = !baselineValid || Boolean(diff.added.length || diff.modified.length || diff.removed.length);
    const runId = randomUUID();
    db.run(
      `INSERT INTO consolidation_runs (id, user_id, status, ownership_token, input_watermark, selection_fingerprint, baseline_run_id, selection_diff, created_at)
       VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
      [runId, userId, ownershipToken, watermark, fingerprint, baselineRunId, jsonText(diff), now],
    );
    for (const output of selected) {
      db.run(
        `INSERT INTO selection_snapshots (id, run_id, user_id, source_output_id, source_session_id, source_fingerprint, source_updated_at, output_snapshot, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [randomUUID(), runId, userId, output.id, output.source_session_id, output.source_fingerprint,
          output.source_updated_at, jsonText(outputSnapshot(output)), now],
      );
    }
    return { outcome: 'claimed', run_id: runId, changed, selection_fingerprint: fingerprint, input_watermark: watermark, baseline_run_id: baselineRunId, selection_diff: diff };
  });
}

function verifyPhase2Owner(db: Db, userId: string, ownershipToken: string, runId: string): boolean {
  return Boolean(db.get(
    `SELECT 1 FROM memory_jobs j JOIN consolidation_runs r ON r.user_id = j.user_id AND r.id = ?
     WHERE j.kind = 'phase2' AND j.user_id = ? AND j.job_key = ? AND j.status = 'running'
       AND j.ownership_token = ? AND r.status = 'running' AND r.ownership_token = ? LIMIT 1`,
    [runId, userId, userId, ownershipToken, ownershipToken]));
}

/** 模型推理期间用户可编辑、删证据或调整置信度；秒级 updated_at 不能充当版本号。 */
function currentOperations(
  db: Db, root: string, operations: PlannedOperation[], existingFacts: Record<string, Array<Record<string, unknown>>>,
  withdrawn: ReadonlySet<string>,
) {
  const versions = new Map<string, { content: string; status: string }>();
  const blocked = new Set<string>();
  const blockedSlots = new Set<string>();
  for (const [namespace, expected] of Object.entries(existingFacts)) {
    const previous = new Map(expected.map(row => [String(row['id']), row]));
    for (const live of listProfileFacts(db, namespace)) {
      const before = previous.get(live.id);
      previous.delete(live.id);
      if (!isProtectedProfileFact(live)) {
        if (before && isDeepStrictEqual(live, { ...before, usage_count: live.usage_count, last_usage: live.last_usage })) {
          versions.set(live.id, { content: live.content, status: live.status });
          continue;
        }
        // 若旧版合并不可再用，不能单独执行其支撑撤回：下一次必须用新画像重新裁决整批。
        if (live.memory_pipeline_managed && live.active_source_memory_output_ids.some(id => withdrawn.has(id))) return null;
      }
      blocked.add(live.id);
      if (live.slot_key) blockedSlots.add(live.slot_key);
    }
    // 本轮读取后被删除：不得把指向它的操作退化成 add，也不能再补一条同槽记录。
    for (const [id, row] of previous) {
      blocked.add(id);
      if (row['slot_key']) blockedSlots.add(String(row['slot_key']));
    }
  }
  const allowed = operations.filter(operation => {
    if (operation.target_fact_ids.some(id => blocked.has(id))) return false;
    if (operation.target_profile_id !== root) return true;
    const slot = slotKeyForFact(String(operation.candidate['fact_type'] ?? ''));
    return !slot || !blockedSlots.has(slot);
  });
  return { operations: allowed, versions };
}

/** Each candidate belongs to one selected output. Match the frozen version, not the live row which may have moved on. */
function unlinkedEvidence(db: Db, runId: string) {
  type Unlink = { output_id: string; fact_id: string; user_id: string; slot_key: string | null; ref: string };
  const rows = db.all<Unlink>(`SELECT u.output_id, u.fact_id, f.user_id, f.slot_key, u.ref
    FROM selection_snapshots s JOIN profile_evidence_unlinks u ON u.output_id = s.source_output_id
      AND u.source_fingerprint = s.source_fingerprint
    JOIN profile_facts f ON f.id = u.fact_id WHERE s.run_id = ?`, [runId]);
  const byOutput = new Map<string, Unlink[]>();
  for (const row of rows) {
    const entries = byOutput.get(row.output_id);
    if (entries) entries.push(row);
    else byOutput.set(row.output_id, [row]);
  }
  return byOutput;
}

function applyConsolidationOperations(
  db: Db, rootUserId: string, operations: PlannedOperation[], runId: string, now: string,
  versions: Map<string, { content: string; status: string }>,
): FactRow[] {
  const touched: FactRow[] = [];
  const unlinked = unlinkedEvidence(db, runId);
  for (const operation of operations) {
    const candidate = { ...operation.candidate };
    const targetUserId = String(operation.target_profile_id || rootUserId);
    const action = String(operation.action ?? 'skip').toLowerCase();
    if (action === 'skip') continue;
    const targetIds = uniqueSorted(normalizeList(operation.target_fact_ids));
    const [outputId] = normalizeList(candidate['source_memory_output_ids']);
    const exclusions = unlinked.get(outputId);
    if (exclusions) {
      const slot = slotKeyForFact(String(candidate['fact_type']));
      const removed = new Set(exclusions.filter(row => row.user_id === targetUserId &&
        (targetIds.includes(row.fact_id) || (!targetIds.length && slot && row.slot_key === slot))).map(row => row.ref));
      if (removed.has(`memory_output:${outputId}`)) continue;
      candidate['source_event_ids'] = normalizeList(candidate['source_event_ids']).filter(id => !removed.has(`event:${id}`));
    }
    const targets = targetIds.length ? db.all<Record<string, unknown>>(
      `SELECT * FROM profile_facts WHERE user_id = ? AND id IN (${targetIds.map(() => '?').join(',')})`,
      [targetUserId, ...targetIds]).map(decodeFact) : [];
    if (targets.length !== targetIds.length || targets.some(isProtectedProfileFact)) continue;
    if (action === 'merge') {
      const target = targets[0];
      if (!target) continue;
      // 校验的是目标版本，而非候选与原文的字面相似度。合法改述仍可合并，替换或停用后不再重放旧建议。
      const version = versions.get(target.id);
      if (!version || target.content !== version.content || target.status !== version.status) continue;
      const merged = mergeCandidateIntoFact(db, target, candidate, now);
      versions.set(target.id, { content: merged.content, status: merged.status });
      touched.push(merged);
      continue;
    }
    if (['replace', 'deprecate', 'conflict', 'archive', 'decay'].includes(action)) {
      if (action === 'decay') {
        for (const before of targets) {
          const factId = before.id;
          const decayed = Math.min(before.confidence, Math.max(0.2, before.confidence * 0.9));
          db.run('UPDATE profile_facts SET confidence = ?, updated_at = ? WHERE id = ? AND user_id = ?', [decayed, now, factId, targetUserId]);
          const after = decodeFact(db.get<Record<string, unknown>>('SELECT * FROM profile_facts WHERE id = ?', [factId]) ?? {});
          insertAudit(db, { userId: targetUserId, action: 'memory_decay', objectType: 'user_profile_facts', objectId: factId, beforeState: before, afterState: after, now });
          touched.push(after);
        }
        continue;
      }
      const nextStatus: Record<string, string> = { replace: 'outdated', deprecate: 'deprecated', conflict: 'conflicted', archive: 'archived' };
      const conflictGroupId = action === 'conflict' ? String(operation.conflict_group_id || `memory-conflict-${runId.slice(0, 12)}`) : null;
      for (const before of targets) {
        const factId = before.id;
        db.run(
          `UPDATE profile_facts SET status = ?, injectable = 0, conflict_group_id = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
          [nextStatus[action] ?? before.status, conflictGroupId, now, factId, targetUserId],
        );
        const after = decodeFact(db.get<Record<string, unknown>>('SELECT * FROM profile_facts WHERE id = ?', [factId]) ?? {});
        insertAudit(db, { userId: targetUserId, action: `memory_${action}`, objectType: 'user_profile_facts', objectId: factId, beforeState: before, afterState: after, now });
        touched.push(after);
      }
    }
    if (['deprecate', 'archive', 'decay'].includes(action)) continue;
    const factType = String(candidate['fact_type'] ?? '');
    if (!ownEntry(AUTOMATIC_DURABLE_FACT_TYPES, factType)) throw new Error(`Automatic memory fact type is not allowed: ${factType}`);
    const payload = candidate['structured_payload'] && typeof candidate['structured_payload'] === 'object' ? { ...candidate['structured_payload'] as Record<string, unknown> } : {};
    for (const key of Object.keys(payload)) {
      if (ownEntry(AUTHORITATIVE_PROFILE_PAYLOAD_KEYS, key.toLowerCase())) throw new Error('Automatic memory cannot overwrite authoritative learning or account data.');
    }
    const validUntil = candidate['valid_until'] === null || candidate['valid_until'] === undefined ? null : String(candidate['valid_until']);
    const expiresAt = parseUtc(validUntil);
    const expired = Boolean(expiresAt && expiresAt.getTime() < Date.now());
    const status = action === 'conflict' ? 'conflicted' : (expired ? 'outdated' : 'active');
    const saved = upsertProfileFact(db, {
      userId: targetUserId, factType, content: String(candidate['claim'] ?? ''),
      structuredPayload: payload, confidence: num(candidate['confidence'] ?? 0.5, 0.5),
      sensitivity: String(candidate['sensitivity'] || 'low') as string,
      sourceEventIds: normalizeList(candidate['source_event_ids']), status, validUntil,
      sourceMemoryOutputIds: normalizeList(candidate['source_memory_output_ids']),
      activeSourceMemoryOutputIds: normalizeList(candidate['source_memory_output_ids']),
      memoryPipelineManaged: true, sourceUpdatedAt: String(candidate['source_updated_at'] || now),
      injectable: !expired && action !== 'conflict',
      conflictGroupId: action === 'conflict' ? String(operation.conflict_group_id || `memory-conflict-${runId.slice(0, 12)}`) : null,
      now,
    });
    if (saved._slot_outcome === 'replaced') versions.delete(saved.id);
    touched.push(saved);
  }
  return touched;
}

function mergeCandidateIntoFact(db: Db, before: FactRow, candidate: Record<string, unknown>, now: string): FactRow {
  const { id: targetFactId, user_id: targetUserId } = before;
  const factType = String(candidate['fact_type'] ?? '');
  if (!ownEntry(AUTOMATIC_DURABLE_FACT_TYPES, factType)) throw new Error(`Automatic memory fact type is not allowed: ${factType}`);
  const claim = String(candidate['claim'] ?? '').trim();
  if (!claim) throw new Error('Semantic merge candidate claim is required.');
  const priorEvents = normalizeList(before.source_event_ids);
  const incomingEvents = normalizeList(candidate['source_event_ids']);
  const priorOutputs = normalizeList(before.source_memory_output_ids);
  const incomingOutputs = normalizeList(candidate['source_memory_output_ids']);
  const mergedEvents = uniqueSorted([...priorEvents, ...incomingEvents]);
  const mergedOutputs = uniqueSorted([...priorOutputs, ...incomingOutputs]);
  const mergedActive = uniqueSorted([...normalizeList(before.active_source_memory_output_ids), ...incomingOutputs]);
  // 同一来源的重新提取不是独立佐证，不能因此再提高用户刚刚手调的置信度。
  const incomingConfidence = num(candidate['confidence'] ?? 0.5, 0.5);
  let confidence = before.confidence;
  if (mergedOutputs.length > priorOutputs.length && incomingConfidence > 0) {
    confidence = Math.max(confidence, incomingConfidence);
    confidence = Math.min(0.99, confidence + (1 - confidence) * 0.08);
  }
  const validUntil = candidate['valid_until'] === null || candidate['valid_until'] === undefined ? before.valid_until : String(candidate['valid_until']);
  const expiresAt = parseUtc(validUntil);
  const expired = Boolean(expiresAt && expiresAt.getTime() < Date.now());
  const preserveConflict = before.status === 'conflicted';
  const status = preserveConflict ? 'conflicted' : expired ? 'outdated' : 'active';
  db.run(
    `UPDATE profile_facts SET content = ?, structured_payload = ?, confidence = ?, sensitivity = ?,
       source_event_ids = ?, status = ?, valid_until = ?, source_updated_at = ?, source_memory_output_ids = ?,
       active_source_memory_output_ids = ?, memory_pipeline_managed = 1, injectable = ?, conflict_group_id = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
    [claim, jsonText({ ...before.structured_payload, ...(candidate['structured_payload'] as Record<string, unknown> ?? {}) }),
      confidence, before.sensitivity, jsonText(mergedEvents), status, validUntil,
      [String(before.source_updated_at ?? ''), String(candidate['source_updated_at'] ?? '')].sort().pop() || now,
      jsonText(mergedOutputs), jsonText(mergedActive), !expired && !preserveConflict ? 1 : 0,
      preserveConflict ? before.conflict_group_id : null, now, targetFactId, targetUserId],
  );
  const after = decodeFact(db.get<Record<string, unknown>>('SELECT * FROM profile_facts WHERE id = ?', [targetFactId]) ?? {});
  insertAudit(db, { userId: targetUserId, action: 'memory_merge', objectType: 'user_profile_facts', objectId: targetFactId, beforeState: before, afterState: after, now });
  return after;
}

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function commitConsolidation(db: Db, input: {
  userId: string; ownershipToken: string; runId: string; operations: PlannedOperation[];
  existingFacts: Record<string, Array<Record<string, unknown>>>;
  summaryText: string; summaryTokenCount: number; summaryTokenBudget?: number;
}): { outcome: string; reason?: string; facts?: FactRow[]; summary?: Record<string, unknown>; run_id?: string; pending_newer_input?: boolean } {
  const now = utcNowSeconds();
  return db.transaction(() => {
    if (!verifyPhase2Owner(db, input.userId, input.ownershipToken, input.runId)) return { outcome: 'failed', reason: 'ownership_lost' };
    const run = db.get<Record<string, unknown>>('SELECT input_watermark, selection_fingerprint, selection_diff FROM consolidation_runs WHERE id = ?', [input.runId]) ?? {};
    const diff = jsonDecode<SelectionDiff>(run['selection_diff'], { added: [], modified: [], removed: [] });
    const withdrawn = new Set(diff.removed.map(snapshot => String(snapshot['id'])));
    for (const change of diff.modified) withdrawn.add(String(change.before['id']));
    const current = currentOperations(db, input.userId, input.operations, input.existingFacts, withdrawn);
    if (!current) {
      const paused = pauseMemoryJob(db, 'phase2', input.userId, input.userId, input.ownershipToken);
      return { ...paused, reason: 'profile_changed', run_id: input.runId };
    }
    withdrawChangedSupport(db, input.userId, withdrawn, now);
    const facts = applyConsolidationOperations(db, input.userId, current.operations, input.runId, now, current.versions);
    facts.push(...finalizeWithdrawnSupport(db, input.userId, now));
    const summary = writeSummary(db, input.userId, {
      sourceRunId: input.runId,
      tokenBudget: input.summaryTokenBudget ?? Math.max(600, Math.max(0, Math.trunc(input.summaryTokenCount))),
      now,
    });
    const snapshots = db.all<{ source_output_id: string; source_fingerprint: string }>(
      'SELECT source_output_id, source_fingerprint FROM selection_snapshots WHERE run_id = ?', [input.runId]);
    db.run('UPDATE session_memory_outputs SET selected_for_phase2 = 0 WHERE user_id = ?', [input.userId]);
    for (const snapshot of snapshots) {
      db.run(
        `UPDATE session_memory_outputs SET selected_for_phase2 = 1, selected_source_fingerprint = ?
         WHERE id = ? AND user_id = ? AND source_fingerprint = ?`,
        [String(snapshot.source_fingerprint), String(snapshot.source_output_id), input.userId, String(snapshot.source_fingerprint)],
      );
    }
    const liveWatermark = String(db.get<{ input_watermark: string }>(
      "SELECT input_watermark FROM memory_jobs WHERE kind = 'phase2' AND user_id = ? AND job_key = ?", [input.userId, input.userId])?.input_watermark ?? '');
    const runWatermark = String(run['input_watermark'] ?? '');
    const hasNewerInput = Boolean(liveWatermark && liveWatermark !== runWatermark);
    db.run('UPDATE consolidation_runs SET status = ?, summary_text = ?, completion_watermark = ?, completed_at = ? WHERE id = ?',
      ['succeeded', summary.summary_text, runWatermark, now, input.runId]);
    db.run('UPDATE selection_snapshots SET is_successful_baseline = 1, committed_at = ? WHERE run_id = ?', [now, input.runId]);
    db.run(
      `UPDATE memory_jobs SET status = ?, last_outcome = 'succeeded', worker_id = NULL, ownership_token = NULL,
         finished_at = ?, lease_expires_at = NULL, next_retry_at = NULL, retry_remaining = 3, last_error = NULL,
         last_success_watermark = ?, last_success_fingerprint = ?, last_success_at = ?,
         input_watermark = CASE WHEN input_watermark IS NULL OR input_watermark = '' THEN ? ELSE input_watermark END,
         claimed_input_generation = NULL, claimed_input_watermark = NULL, claimed_input_fingerprint = NULL, updated_at = ?
       WHERE kind = 'phase2' AND user_id = ? AND job_key = ?`,
      [hasNewerInput ? 'pending' : 'succeeded', now, runWatermark, String(run['selection_fingerprint'] ?? ''), now, runWatermark, now, input.userId, input.userId],
    );
    return { outcome: 'succeeded', facts, summary: summary as unknown as Record<string, unknown>, run_id: input.runId, pending_newer_input: hasNewerInput };
  });
}

function withdrawChangedSupport(db: Db, rootUserId: string, withdrawn: ReadonlySet<string>, now: string): void {
  if (!withdrawn.size) return;
  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM profile_facts WHERE (user_id = ? OR user_id LIKE ?) AND memory_pipeline_managed = 1 AND status <> 'deleted'`,
    [rootUserId, `${rootUserId}-sess-%`],
  );
  for (const row of rows) {
    // 人工停用只锁定内容和状态；基线推进前仍须撤回失效支撑，否则恢复后会误用旧来源。
    const fact = decodeFact(row);
    const active = fact.active_source_memory_output_ids;
    const retained = active.filter(value => !withdrawn.has(value));
    if (retained.length === active.length) continue;
    db.run('UPDATE profile_facts SET active_source_memory_output_ids = ?, updated_at = ? WHERE id = ? AND user_id = ?',
      [jsonText(retained), now, fact.id, fact.user_id]);
  }
}

function finalizeWithdrawnSupport(db: Db, rootUserId: string, now: string): FactRow[] {
  const touched: FactRow[] = [];
  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM profile_facts WHERE (user_id = ? OR user_id LIKE ?) AND memory_pipeline_managed = 1
       AND status = 'active' AND source_memory_output_ids NOT IN ('', '[]')`,
    [rootUserId, `${rootUserId}-sess-%`],
  );
  for (const row of rows) {
    const before = decodeFact(row);
    if (isProtectedProfileFact(before) || normalizeList(before.active_source_memory_output_ids).length) continue;
    db.run("UPDATE profile_facts SET status = 'outdated', injectable = 0, updated_at = ? WHERE id = ? AND user_id = ?", [now, before.id, before.user_id]);
    const after = decodeFact(db.get<Record<string, unknown>>('SELECT * FROM profile_facts WHERE id = ?', [before.id]) ?? {});
    insertAudit(db, { userId: before.user_id, action: 'memory_support_withdrawn', objectType: 'user_profile_facts', objectId: before.id, beforeState: before, afterState: after, now });
    touched.push(after);
  }
  return touched;
}

export function completeUnchangedConsolidation(db: Db, userId: string, ownershipToken: string, runId: string): { outcome: string; reason?: string; run_id?: string; summary?: Record<string, unknown>; pending_newer_input?: boolean } {
  const now = utcNowSeconds();
  return db.transaction(() => {
    if (!verifyPhase2Owner(db, userId, ownershipToken, runId)) return { outcome: 'failed', reason: 'ownership_lost' };
    const run = db.get<Record<string, unknown>>('SELECT input_watermark, selection_fingerprint FROM consolidation_runs WHERE id = ?', [runId]) ?? {};
    const liveWatermark = String(db.get<{ input_watermark: string }>(
      "SELECT input_watermark FROM memory_jobs WHERE kind = 'phase2' AND user_id = ? AND job_key = ?", [userId, userId])?.input_watermark ?? '');
    const runWatermark = String(run['input_watermark'] ?? '');
    const hasNewerInput = Boolean(liveWatermark && liveWatermark !== runWatermark);
    const previous = getMemorySummary(db, userId);
    const summary = writeSummary(db, userId, { sourceRunId: runId, tokenBudget: previous ? Math.max(600, previous.token_count) : 600, now });
    db.run('UPDATE consolidation_runs SET status = ?, completion_watermark = ?, summary_text = ?, completed_at = ? WHERE id = ?',
      ['succeeded', runWatermark, summary.summary_text, now, runId]);
    db.run('UPDATE selection_snapshots SET is_successful_baseline = 1, committed_at = ? WHERE run_id = ?', [now, runId]);
    const snapshots = db.all<{ source_output_id: string; source_fingerprint: string }>(
      'SELECT source_output_id, source_fingerprint FROM selection_snapshots WHERE run_id = ?', [runId]);
    db.run('UPDATE session_memory_outputs SET selected_for_phase2 = 0 WHERE user_id = ?', [userId]);
    for (const snapshot of snapshots) {
      db.run(
        `UPDATE session_memory_outputs SET selected_for_phase2 = 1, selected_source_fingerprint = ?
         WHERE id = ? AND user_id = ? AND source_fingerprint = ?`,
        [String(snapshot.source_fingerprint), String(snapshot.source_output_id), userId, String(snapshot.source_fingerprint)],
      );
    }
    db.run(
      `UPDATE memory_jobs SET status = ?, last_outcome = 'up_to_date', worker_id = NULL, ownership_token = NULL,
         finished_at = ?, lease_expires_at = NULL, next_retry_at = NULL, retry_remaining = 3, last_error = NULL,
         last_success_watermark = ?, last_success_fingerprint = ?, last_success_at = ?,
         input_watermark = CASE WHEN input_watermark IS NULL OR input_watermark = '' THEN ? ELSE input_watermark END,
         claimed_input_generation = NULL, claimed_input_watermark = NULL, claimed_input_fingerprint = NULL, updated_at = ?
       WHERE kind = 'phase2' AND user_id = ? AND job_key = ?`,
      [hasNewerInput ? 'pending' : 'succeeded', now, runWatermark, String(run['selection_fingerprint'] ?? ''), now, runWatermark, now, userId, userId],
    );
    return { outcome: 'up_to_date', run_id: runId, summary: summary as unknown as Record<string, unknown>, pending_newer_input: hasNewerInput };
  });
}

export function failConsolidation(
  db: Db, userId: string, ownershipToken: string, runId: string | null, error: string, backoffSeconds = 30,
  selection?: Phase2Selection,
): { outcome: string; reason?: string; job_status?: string; retry_remaining?: number; pending_newer_input?: boolean } {
  const nowDate = new Date(Math.floor(Date.now() / 1000) * 1000);
  const now = utcNowSeconds(nowDate);
  return db.transaction(() => {
    const row = db.get<Record<string, unknown>>(
      "SELECT * FROM memory_jobs WHERE kind = 'phase2' AND user_id = ? AND job_key = ? AND status = 'running' AND ownership_token = ?",
      [userId, userId, ownershipToken]);
    if (!row) return { outcome: 'failed', reason: 'ownership_lost' };
    const job = decodeJob(row);
    const notified = job.input_generation > (job.claimed_input_generation ?? 0);
    const fingerprint = notified ? selectionFingerprint(selectPhase2Inputs(db, userId, selection).map(outputSnapshot))
      : job.claimed_input_fingerprint ?? job.input_fingerprint;
    const changed = notified && fingerprint !== job.claimed_input_fingerprint;
    const remaining = changed ? 3 : Math.max(0, job.retry_remaining - 1);
    const status = changed ? 'pending' : remaining === 0 ? 'exhausted' : 'backoff';
    const retryAt = status === 'backoff' ? utcNowSeconds(new Date(nowDate.getTime() + Math.max(1, backoffSeconds) * 1000)) : null;
    db.run(
      `UPDATE memory_jobs SET status = ?, last_outcome = 'failed', worker_id = NULL, ownership_token = NULL,
         finished_at = ?, lease_expires_at = NULL, next_retry_at = ?, retry_remaining = ?, last_error = ?,
         input_fingerprint = ?, claimed_input_generation = NULL, claimed_input_watermark = NULL,
         claimed_input_fingerprint = NULL, updated_at = ?
       WHERE kind = 'phase2' AND user_id = ? AND job_key = ?`,
      [status, now, retryAt, remaining, changed ? null : String(error).slice(0, 1000), fingerprint, now, userId, userId],
    );
    if (runId) {
      db.run("UPDATE consolidation_runs SET status = 'failed', failure = ?, completed_at = ? WHERE id = ? AND status = 'running' AND ownership_token = ?",
        [String(error).slice(0, 1000), now, runId, ownershipToken]);
    }
    return { outcome: 'failed', job_status: status, retry_remaining: remaining, pending_newer_input: changed };
  });
}

export { canonicalJson };
