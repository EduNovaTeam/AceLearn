/**
 * 对话上下文检查点：按历史预算（CHAT_HISTORY_TOKEN_BUDGET）触发压缩，把旧原文重写成
 * 单个 checkpoint；原文始终保留在 chat_messages，任何时刻都能从原文重建。
 *
 * 正确性只依赖数据库里的 version（CAS）：没有进程内锁参与，单连接 SQLite 与多进程
 * 语义一致。
 */
import { createHash } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { envInt } from '@/server/config';
import type { Db, DbRow } from '@/server/db';
import { threadRows } from '@/server/learning/branches';
import {
  CHAT_CONTEXT_CHECKPOINT_PREFIX,
  CHAT_CONTEXT_COMPACTION_SYSTEM,
  CHAT_CONTEXT_EXISTING_CHECKPOINT,
  CHAT_CONTEXT_FINALIZE,
  renderPrompt,
} from './prompts';
import {
  TOKEN_ESTIMATOR_VERSION,
  estimateMessages,
  estimateText,
  promptHash,
  type EstimableMessage,
} from './tokens';

export class ChatContextError extends Error {}
export class ChatContextConflictError extends ChatContextError {}
export class ChatContextCompactionError extends ChatContextError {}
export class ChatContextBudgetError extends ChatContextError {}

const MAX_COMPACTION_CAS_RETRIES_DEFAULT = 4;

/** 本轮原文保留的用户轮数（测试可改环境变量）。 */
export function recentUserTurns(): number {
  return envInt('CHAT_CONTEXT_RECENT_USER_TURNS', 3, 1, 12);
}
/** checkpoint 的估算 token 上限。 */
export function checkpointMaxTokens(): number {
  return envInt('CHAT_CONTEXT_CHECKPOINT_MAX_TOKENS', 4096, 256, 32768);
}
export function safetyMarginTokens(): number {
  return envInt('CHAT_CONTEXT_SAFETY_MARGIN_TOKENS', 2048, 0, 131072);
}
export function maxCompactionAttempts(): number {
  return envInt('CHAT_CONTEXT_MAX_CAS_RETRIES', MAX_COMPACTION_CAS_RETRIES_DEFAULT, 1, 12);
}
/** 历史预算：checkpoint + 原文超过它就压缩（降成本的主要旋钮）。 */
export function historyTokenBudget(): number {
  return envInt('CHAT_HISTORY_TOKEN_BUDGET', 6000, 256, 200_000);
}

export interface StoredMessage {
  id: number;
  role: string;
  content: string;
  /** 只有 loadCheckpointSnapshot 填充；raw_source_hash 不包含它。 */
  status?: string;
}

export interface CheckpointSnapshot {
  sessionId: string;
  /** checkpoint 所属的对话：它覆盖的原文是整个会话的讲解 + 本对话的问答（THREAD_ROWS）。 */
  conversationId: string;
  version: number;
  formatVersion: number;
  checkpointText: string;
  coveredFromMessageId: number | null;
  coveredThroughMessageId: number | null;
  sourceMessageCount: number;
  sourceHash: string | null;
  compactionModel: string | null;
  lastPromptModel: string | null;
  lastPromptEstimatedTokens: number | null;
  lastPromptReportedTokens: number | null;
  /** false = 快照覆盖了在飞消息（只读的内存视图，不参与 CAS）。 */
  canUpdate: boolean;
}

export interface GeneratedCheckpoint {
  text: string;
  modelName: string;
  inputTokens: number;
  checkpointTokens: number;
}

export interface CompactionCallResult {
  text: string;
  reportedInputTokens: number;
}

export interface CompactionPrompt {
  modelName: string;
  system: string;
  messages: ModelMessage[];
  maxTokens: number;
}

export type CompactionRunner = (prompt: CompactionPrompt) => Promise<CompactionCallResult>;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

export function rawSourceHash(rows: readonly StoredMessage[]): string {
  const payload = rows.map(row => ({ id: row.id, role: row.role, content: row.content }));
  return createHash('sha256').update(stableStringify(payload), 'utf8').digest('hex');
}

function extendSourceHash(previousHash: string | null, rows: readonly StoredMessage[]): string | null {
  if (!rows.length) return previousHash;
  return createHash('sha256').update(stableStringify({
    previous_hash: previousHash ?? '',
    segment_hash: rawSourceHash(rows),
    segment_from: rows[0].id,
    segment_through: rows[rows.length - 1].id,
    segment_count: rows.length,
  }), 'utf8').digest('hex');
}

/** 一个对话的模型上下文原文：整个会话的讲解（conversation_id 为空）+ 本对话当前分支的问答。 */

/** 幂等建 checkpoint 行；对话不属于该会话时抛错。 */
export function ensureCheckpointRow(db: Db, sessionId: string, conversationId: string): void {
  if (db.get('SELECT 1 FROM context_checkpoints WHERE conversation_id = ?', [conversationId])) return;
  if (!db.get('SELECT 1 FROM conversations WHERE id = ? AND session_id = ?', [conversationId, sessionId])) {
    throw new ChatContextError(`对话会话不存在：${sessionId}`);
  }
  const now = Date.now();
  db.run(
    `INSERT INTO context_checkpoints
       (conversation_id, session_id, version, format_version, checkpoint_text, source_message_count, token_estimator_version,
        created_at, updated_at)
     VALUES (?, ?, 0, 2, '', 0, ?, ?, ?)
     ON CONFLICT (conversation_id) DO NOTHING`,
    [conversationId, sessionId, TOKEN_ESTIMATOR_VERSION, now, now],
  );
}

function sourceMetadataValid(db: Db, checkpoint: CheckpointSnapshot): boolean {
  const through = checkpoint.coveredThroughMessageId;
  if (through === null) return !checkpoint.checkpointText && checkpoint.sourceMessageCount === 0;
  if (!checkpoint.sourceHash) return false;
  const thread = threadRows(db, checkpoint.sessionId, checkpoint.conversationId);
  const row = db.get<{ count: number; first_id: number | null; last_id: number | null }>(
    `SELECT count(*) AS count, min(id) AS first_id, max(id) AS last_id FROM chat_messages WHERE ${thread.clause} AND id <= ?`,
    [...thread.params, through],
  );
  return Number(row?.count ?? 0) === checkpoint.sourceMessageCount
    && (row?.first_id ?? null) === checkpoint.coveredFromMessageId
    && (row?.last_id ?? null) === through;
}

function rawRebuildSnapshot(checkpoint: CheckpointSnapshot, canUpdate: boolean): CheckpointSnapshot {
  return {
    ...checkpoint,
    formatVersion: 0,
    checkpointText: '',
    coveredFromMessageId: null,
    coveredThroughMessageId: null,
    sourceMessageCount: 0,
    sourceHash: null,
    compactionModel: null,
    canUpdate,
  };
}

export interface LoadedCheckpoint {
  checkpoint: CheckpointSnapshot;
  /** 尚未被 checkpoint 覆盖的原文行（id 升序）。 */
  rows: StoredMessage[];
}

/**
 * 载入一个对话的 checkpoint 快照与未覆盖的原文行：`id < 当前消息` 且 `id > covered_through`。
 * 源元数据与 chat_messages 对不上（并发/手工改动）时退回「从头重建」。
 */
export function loadCheckpointSnapshot(db: Db, sessionId: string, conversationId: string, currentUserMessageId: number): LoadedCheckpoint {
  ensureCheckpointRow(db, sessionId, conversationId);
  const owner = db.get<{ session_id: string; conversation_id: string | null }>(
    'SELECT session_id, conversation_id FROM chat_messages WHERE id = ?', [currentUserMessageId],
  );
  if (!owner || owner.session_id !== sessionId || (owner.conversation_id !== null && owner.conversation_id !== conversationId)) {
    throw new ChatContextError('当前用户消息不属于该对话会话。');
  }
  const row = db.get<{
    version: number; format_version: number; checkpoint_text: string;
    covered_from_message_id: number | null; covered_through_message_id: number | null;
    source_message_count: number; source_hash: string | null; compaction_model: string | null;
    last_prompt_model: string | null; last_prompt_estimated_tokens: number | null; last_prompt_reported_tokens: number | null;
  } & DbRow>(
    `SELECT version, format_version, checkpoint_text, covered_from_message_id, covered_through_message_id,
            source_message_count, source_hash, compaction_model,
            last_prompt_model, last_prompt_estimated_tokens, last_prompt_reported_tokens
     FROM context_checkpoints WHERE conversation_id = ?`,
    [conversationId],
  );
  if (!row) throw new ChatContextConflictError('重建期间对话检查点被移除。');
  let checkpoint: CheckpointSnapshot = {
    sessionId,
    conversationId,
    version: Number(row.version ?? 0),
    formatVersion: Number(row.format_version ?? 0),
    checkpointText: String(row.checkpoint_text ?? ''),
    coveredFromMessageId: row.covered_from_message_id === null ? null : Number(row.covered_from_message_id),
    coveredThroughMessageId: row.covered_through_message_id === null ? null : Number(row.covered_through_message_id),
    sourceMessageCount: Number(row.source_message_count ?? 0),
    sourceHash: row.source_hash,
    compactionModel: row.compaction_model,
    lastPromptModel: row.last_prompt_model,
    lastPromptEstimatedTokens: row.last_prompt_estimated_tokens === null ? null : Number(row.last_prompt_estimated_tokens),
    lastPromptReportedTokens: row.last_prompt_reported_tokens === null ? null : Number(row.last_prompt_reported_tokens),
    canUpdate: true,
  };
  if (checkpoint.coveredThroughMessageId !== null && checkpoint.coveredThroughMessageId >= currentUserMessageId) {
    checkpoint = rawRebuildSnapshot(checkpoint, false);
  } else if (!sourceMetadataValid(db, checkpoint)) {
    checkpoint = rawRebuildSnapshot(checkpoint, true);
  }
  const thread = threadRows(db, sessionId, conversationId);
  const active = checkpoint.coveredThroughMessageId === null
    ? db.all<{ id: number; role: string; content: string; status: string }>(
      `SELECT id, role, content, status FROM chat_messages WHERE ${thread.clause} AND id < ? ORDER BY id ASC`,
      [...thread.params, currentUserMessageId],
    )
    : db.all<{ id: number; role: string; content: string; status: string }>(
      `SELECT id, role, content, status FROM chat_messages WHERE ${thread.clause} AND id < ? AND id > ? ORDER BY id ASC`,
      [...thread.params, currentUserMessageId, checkpoint.coveredThroughMessageId],
    );
  return {
    checkpoint,
    rows: active.map(item => ({
      id: Number(item.id), role: String(item.role), content: String(item.content), status: String(item.status ?? ''),
    })),
  };
}

export interface CommitCheckpointInput {
  checkpoint: CheckpointSnapshot;
  /** 被压缩进 checkpoint 的原文行（必须与数据库里的区间逐字一致）。 */
  sourceRows: readonly StoredMessage[];
  targetThrough: number;
  generated: GeneratedCheckpoint;
  targetModel: string;
  targetContextLimit: number;
}

/** CAS 写入：只有 version 仍等于读到的版本才提交；同区间同哈希视为已赢下竞争。 */
export function commitCheckpoint(db: Db, input: CommitCheckpointInput): void {
  const { checkpoint, sourceRows, targetThrough, generated } = input;
  const previousThrough = checkpoint.coveredThroughMessageId;
  const thread = threadRows(db, checkpoint.sessionId, checkpoint.conversationId);
  const current = previousThrough === null
    ? db.all<{ id: number; role: string; content: string }>(
      `SELECT id, role, content FROM chat_messages WHERE ${thread.clause} AND id <= ? ORDER BY id ASC`,
      [...thread.params, targetThrough],
    )
    : db.all<{ id: number; role: string; content: string }>(
      `SELECT id, role, content FROM chat_messages WHERE ${thread.clause} AND id <= ? AND id > ? ORDER BY id ASC`,
      [...thread.params, targetThrough, previousThrough],
    );
  const currentRows: StoredMessage[] = current.map(item => ({
    id: Number(item.id), role: String(item.role), content: String(item.content),
  }));
  if (rawSourceHash(currentRows) !== rawSourceHash(sourceRows)) {
    throw new ChatContextConflictError('压缩期间检查点原文区间发生变化。');
  }
  const sourceHash = extendSourceHash(checkpoint.sourceHash, currentRows);
  const coveredFrom = checkpoint.coveredFromMessageId ?? currentRows[0]?.id ?? null;
  const sourceMessageCount = checkpoint.sourceMessageCount + currentRows.length;
  const { changes } = db.run(
    `UPDATE context_checkpoints SET
       version = version + 1,
       format_version = 2,
       checkpoint_text = ?,
       covered_from_message_id = ?,
       covered_through_message_id = ?,
       source_message_count = ?,
       source_hash = ?,
       target_model = ?,
       target_context_limit = ?,
       compaction_model = ?,
       compaction_input_tokens = ?,
       checkpoint_tokens = ?,
       token_estimator_version = ?,
       updated_at = ?
     WHERE conversation_id = ? AND version = ?`,
    [generated.text, coveredFrom, targetThrough, sourceMessageCount, sourceHash, input.targetModel,
      input.targetContextLimit, generated.modelName, generated.inputTokens, generated.checkpointTokens,
      TOKEN_ESTIMATOR_VERSION, Date.now(), checkpoint.conversationId, checkpoint.version],
  );
  if (changes === 1) return;
  const after = db.get<{ covered_through_message_id: number | null; source_hash: string | null }>(
    'SELECT covered_through_message_id, source_hash FROM context_checkpoints WHERE conversation_id = ?',
    [checkpoint.conversationId],
  );
  if (!after) throw new ChatContextConflictError('压缩期间对话检查点被移除。');
  if (Number(after.covered_through_message_id) === targetThrough && after.source_hash === sourceHash) return;
  throw new ChatContextConflictError('更新的检查点赢下了 CAS 竞争。');
}

/**
 * 压缩裁剪点：保护最近 N 个用户轮 + 最后一个「已配对回答」的用户轮，返回它们之前那一行的 id。
 * 没有可压缩内容时返回 null。
 */
export function selectCompactionCutoff(rows: readonly StoredMessage[], recentTurns: number): number | null {
  if (!rows.length) return null;
  const userPositions: number[] = [];
  rows.forEach((row, index) => { if (row.role === 'user') userPositions.push(index); });
  if (!userPositions.length) return rows[rows.length - 1].id;

  const completeUserPositions: number[] = [];
  userPositions.forEach((position, index) => {
    const nextUserPosition = index + 1 < userPositions.length ? userPositions[index + 1] : rows.length;
    if (rows.slice(position + 1, nextUserPosition).some(row => row.role === 'assistant')) {
      completeUserPositions.push(position);
    }
  });

  const protectedPositions = new Set(userPositions.slice(-Math.max(1, recentTurns)));
  if (completeUserPositions.length) protectedPositions.add(completeUserPositions[completeUserPositions.length - 1]);
  const earliest = Math.min(...protectedPositions);
  if (earliest <= 0) return null;
  return rows[earliest - 1].id;
}

/** checkpoint 文本超限或格式过旧时需要重写（即使历史没超预算）。 */
export function checkpointNeedsRewrite(checkpoint: CheckpointSnapshot, inputBudget: number): boolean {
  if (!checkpoint.checkpointText) return false;
  const limit = Math.min(checkpointMaxTokens(), Math.max(1, Math.floor(inputBudget / 3)));
  return checkpoint.formatVersion < 2 || estimateText(checkpoint.checkpointText) > limit;
}

export function checkpointPrefix(checkpointText: string): string {
  return renderPrompt(CHAT_CONTEXT_CHECKPOINT_PREFIX, { checkpoint: checkpointText });
}

export interface PromptSourceMessage {
  role: 'user' | 'assistant';
  content: string;
}

function buildCompactionPrompt(
  rollingCheckpoint: string,
  sourceMessages: readonly PromptSourceMessage[],
  checkpointTokenLimit: number,
): { system: string; messages: ModelMessage[] } {
  const messages: ModelMessage[] = [];
  if (rollingCheckpoint) {
    messages.push({ role: 'user', content: renderPrompt(CHAT_CONTEXT_EXISTING_CHECKPOINT, { checkpoint: rollingCheckpoint }) });
  }
  for (const message of sourceMessages) messages.push({ role: message.role, content: message.content });
  messages.push({ role: 'user', content: renderPrompt(CHAT_CONTEXT_FINALIZE, { max_tokens: checkpointTokenLimit }) });
  return { system: CHAT_CONTEXT_COMPACTION_SYSTEM, messages };
}

function estimatePromptTokens(prompt: { system: string; messages: readonly ModelMessage[] }): number {
  return estimateMessages([{ role: 'system', content: prompt.system }, ...prompt.messages as EstimableMessage[]]);
}

export function splitText(text: string, tokenBudget: number): [string, string] {
  if (!text || tokenBudget <= 0) return ['', text];
  let low = 1, high = text.length, best = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (estimateText(text.slice(0, middle)) <= tokenBudget) { best = middle; low = middle + 1; }
    else high = middle - 1;
  }
  return best <= 0 ? ['', text] : [text.slice(0, best), text.slice(best)];
}

function splitSourceMessage(message: PromptSourceMessage, tokenBudget: number): [PromptSourceMessage | null, PromptSourceMessage | null] {
  const overhead = estimateMessages([{ role: message.role, content: '' }]);
  const [head, tail] = splitText(message.content, Math.max(0, tokenBudget - overhead));
  return [
    head ? { role: message.role, content: head } : null,
    tail ? { role: message.role, content: tail } : null,
  ];
}

export interface CompactCheckpointOptions {
  priorCheckpoint: string;
  sourceMessages: readonly PromptSourceMessage[];
  /** 触发方的输入预算（历史预算），checkpoint 上限取其 1/3。 */
  targetInputBudget: number;
  /** 压缩模型（功能模型）的上下文窗口。 */
  compactorContextLimit: number;
  modelName: string;
  runner: CompactionRunner;
}

/**
 * 有界压缩：把「旧 checkpoint + 新原文」重写成单个 checkpoint。
 * checkpoint 上限 = min(CHAT_CONTEXT_CHECKPOINT_MAX_TOKENS, budget/3)；
 * 单条原文放不进压缩模型预算时二分切分。
 */
export async function compactCheckpoint(options: CompactCheckpointOptions): Promise<GeneratedCheckpoint> {
  const checkpointLimit = Math.min(checkpointMaxTokens(), Math.max(1, Math.floor(options.targetInputBudget / 3)));
  const compactorBudget = Math.max(1024, options.compactorContextLimit - checkpointLimit - safetyMarginTokens());
  const run = options.runner;

  let rolling = options.priorCheckpoint.trim();
  const pending = options.sourceMessages.map(message => ({ ...message }));
  if (rolling && estimatePromptTokens(buildCompactionPrompt(rolling, [], checkpointLimit)) > compactorBudget) {
    pending.unshift({ role: 'user', content: renderPrompt(CHAT_CONTEXT_EXISTING_CHECKPOINT, { checkpoint: rolling }) });
    rolling = '';
  }
  if (!pending.length && !rolling) throw new ChatContextCompactionError('没有可压缩的上下文内容。');

  let totalInputTokens = 0;
  let madeCall = false;
  while (pending.length) {
    const batch: PromptSourceMessage[] = [];
    while (pending.length) {
      const next = pending[0];
      const candidate = [...batch, next];
      if (estimatePromptTokens(buildCompactionPrompt(rolling, candidate, checkpointLimit)) <= compactorBudget) {
        batch.push(next);
        pending.shift();
        continue;
      }
      if (batch.length) break;
      pending.shift();
      const base = estimatePromptTokens(buildCompactionPrompt(rolling, [], checkpointLimit));
      const [head, tail] = splitSourceMessage(next, compactorBudget - base);
      if (!head) throw new ChatContextCompactionError('单条原文无法放入压缩模型上下文。');
      batch.push(head);
      if (tail) pending.unshift(tail);
      break;
    }
    const prompt = buildCompactionPrompt(rolling, batch, checkpointLimit);
    const estimatedInput = estimatePromptTokens(prompt);
    if (estimatedInput > compactorBudget) throw new ChatContextCompactionError('压缩提示词超出模型输入预算。');
    const result = await run({ modelName: options.modelName, system: prompt.system, messages: prompt.messages, maxTokens: checkpointLimit });
    const next = String(result.text ?? '').trim();
    if (!next) throw new ChatContextCompactionError('压缩模型返回了空 checkpoint。');
    const checkpointTokens = estimateText(next);
    if (checkpointTokens > checkpointLimit) throw new ChatContextCompactionError('压缩模型返回的 checkpoint 超过上限。');
    totalInputTokens += Math.max(estimatedInput, Math.trunc(result.reportedInputTokens || 0));
    rolling = next;
    madeCall = true;
  }

  // 只有旧 checkpoint、没有新原文时，也可能需要按新格式/预算重写。
  if (!options.sourceMessages.length && !madeCall) {
    const prompt = buildCompactionPrompt('', [{ role: 'user', content: renderPrompt(CHAT_CONTEXT_EXISTING_CHECKPOINT, { checkpoint: rolling }) }], checkpointLimit);
    const estimatedInput = estimatePromptTokens(prompt);
    if (estimatedInput > compactorBudget) throw new ChatContextCompactionError('已有 checkpoint 放不进压缩模型上下文。');
    const result = await run({ modelName: options.modelName, system: prompt.system, messages: prompt.messages, maxTokens: checkpointLimit });
    const rewritten = String(result.text ?? '').trim();
    if (!rewritten || estimateText(rewritten) > checkpointLimit) throw new ChatContextCompactionError('压缩模型返回了非法 checkpoint。');
    totalInputTokens += Math.max(estimatedInput, Math.trunc(result.reportedInputTokens || 0));
    rolling = rewritten;
  }

  return { text: rolling, modelName: options.modelName, inputTokens: totalInputTokens, checkpointTokens: estimateText(rolling) };
}

export interface ProviderUsageInput {
  modelName: string;
  promptMessages: readonly EstimableMessage[];
  promptTokens: number;
  throughMessageId?: number | null;
}

/**
 * 把本轮 provider 实测输入用量写回对话的 checkpoint 行（用于保守校准估算）。
 * 只接受比已记录更靠后的消息边界，避免旧回合覆盖新回合。
 */
export function recordProviderUsage(db: Db, sessionId: string, conversationId: string, input: ProviderUsageInput): void {
  const reported = Math.max(0, Math.trunc(input.promptTokens));
  if (reported <= 0) return;
  ensureCheckpointRow(db, sessionId, conversationId);
  const through = input.throughMessageId === undefined || input.throughMessageId === null
    ? null : Math.trunc(input.throughMessageId);
  const now = Date.now();
  db.run(
    `UPDATE context_checkpoints SET
       last_prompt_hash = ?,
       last_prompt_model = ?,
       last_prompt_estimated_tokens = ?,
       last_prompt_reported_tokens = ?,
       last_prompt_through_message_id = ?,
       updated_at = ?
     WHERE conversation_id = ? ${through === null ? '' : 'AND (last_prompt_through_message_id IS NULL OR last_prompt_through_message_id <= ?)'}`,
    [promptHash(input.promptMessages), input.modelName, estimateMessages(input.promptMessages), reported,
      through, now, conversationId, ...(through === null ? [] : [through])],
  );
}
