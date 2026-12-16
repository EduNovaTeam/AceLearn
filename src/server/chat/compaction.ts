/**
 * 对话上下文检查点：按历史预算（CHAT_HISTORY_TOKEN_BUDGET）触发压缩，把旧原文重写成
 * 单个 checkpoint；原文始终保留在 chat_messages，任何时刻都能从原文重建。
 *
 * 重用时校验可见原文前缀的指纹，提交时在同一事务内重查来源并用 version 执行 CAS。
 */
import { createHash } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { envInt } from '@/server/config';
import type { Db, DbRow } from '@/server/db';
import { threadRows } from '@/server/learning/branches';
import { parseMessageContent, type ParsedChatMessage } from './store';
import {
  CHAT_CONTEXT_CHECKPOINT_PREFIX,
  CHAT_CONTEXT_COMPACTION_SYSTEM,
  CHAT_CONTEXT_EXISTING_CHECKPOINT,
  CHAT_CONTEXT_FINALIZE,
  renderPrompt,
} from './prompts';
import {
  TOKEN_ESTIMATOR_VERSION,
  estimateMessage,
  estimateMessages,
  estimateText,
  promptHash,
  truncateToTokens,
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
  status?: string;
  /** 同轮的 user 行（兼容早期交错写入的问答）。 */
  turnStartId?: number;
}

export interface HistoryRow extends StoredMessage {
  role: 'user' | 'assistant';
  parsed: ParsedChatMessage;
  turnStartId: number;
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
  /** false = 只读原文视图（关闭压缩或快照已覆盖本轮），不可回退持久化游标。 */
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
  finishReason: string;
  reportedInputTokens: number;
}

export interface CompactionPrompt {
  modelName: string;
  system: string;
  messages: ModelMessage[];
  maxTokens: number;
}

export type CompactionRunner = (prompt: CompactionPrompt) => Promise<CompactionCallResult>;

/** 摘要只对生成时可见的前缀有效。逐行哈希，包含会改变提示词含义的终态。 */
function sourceHashThrough(rows: readonly HistoryRow[], count: number): string {
  const hash = createHash('sha256');
  for (let index = 0; index < count; index += 1) {
    const { id, role, status, content } = rows[index];
    hash.update(JSON.stringify([id, role, status, content.length])).update(content);
  }
  return hash.digest('hex');
}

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

interface VisibleHistory {
  rows: HistoryRow[];
  /** 最早未终态的轮首；即使它尚不可见，覆盖游标也不能越过它。 */
  pendingFrom: number | null;
}

/** 先在完整分支上选正式讲解和最新尝试，再排除在途轮次、划分摘要和原文。 */
function visibleHistory(db: Db, sessionId: string, conversationId: string, before: number, page: number, completeOnly = false): VisibleHistory {
  const thread = threadRows(db, sessionId, conversationId);
  const raw = db.all<{ id: number; role: string; content: string; status: string }>(
    `SELECT id, role, content, status FROM chat_messages WHERE ${thread.clause} AND id < ? ORDER BY id ASC`,
    [...thread.params, before],
  );
  const rows: HistoryRow[] = [];
  const users = new Map<string, number>();
  const pending = new Set<number>();
  const answered = completeOnly ? new Set<number>() : null;
  const formal = new Map<number, number>();
  const draft = new Map<number, number>();
  let pendingFrom: number | null = null;
  let lastUser: number | undefined;
  for (const item of raw) {
    const { id, role, content, status } = item;
    if (role !== 'user' && role !== 'assistant') continue;
    const parsed = parseMessageContent(content);
    const key = parsed.requestId && `${parsed.kind}:${parsed.requestId}`;
    if (role === 'user') {
      lastUser = id;
      if (key) users.set(key, id);
    }
    const turnStartId = (key ? users.get(key) : lastUser) ?? id;
    if (status === 'streaming' || status === 'pending') {
      // 最新尝试已经替代旧草稿，但尚未取代这页的正式讲解。
      if (role === 'assistant' && parsed.kind === 'explain' && parsed.page) draft.delete(parsed.page);
      pending.add(turnStartId);
      pendingFrom = Math.min(pendingFrom ?? turnStartId, turnStartId);
      continue;
    }
    if (parsed.page && parsed.page > page) continue;
    if (role === 'assistant') answered?.add(turnStartId);
    if (parsed.kind === 'explain' && parsed.page && role === 'assistant') {
      if (status === 'done') {
        formal.set(parsed.page, turnStartId);
        draft.delete(parsed.page);
      } else draft.set(parsed.page, turnStartId);
    }
    rows.push({ id, role, content, status, parsed, turnStartId });
  }
  return {
    rows: rows.filter(({ parsed, turnStartId }) => !pending.has(turnStartId)
      && (!answered || answered.has(turnStartId))
      && (parsed.kind !== 'explain' || !parsed.page
        || formal.get(parsed.page) === turnStartId || draft.get(parsed.page) === turnStartId)),
    pendingFrom,
  };
}

function sourceMetadataValid(history: VisibleHistory, checkpoint: CheckpointSnapshot): boolean {
  const through = checkpoint.coveredThroughMessageId;
  if (through === null) return !checkpoint.checkpointText && checkpoint.sourceMessageCount === 0;
  if (history.pendingFrom !== null && through >= history.pendingFrom) return false;
  const count = checkpoint.sourceMessageCount;
  return Boolean(checkpoint.checkpointText) && count > 0
    && history.rows[0]?.id === checkpoint.coveredFromMessageId
    && history.rows[count - 1]?.id === through
    && sourceHashThrough(history.rows, count) === checkpoint.sourceHash;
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

export interface LoadedCheckpoint extends VisibleHistory {
  checkpoint: CheckpointSnapshot;
}

/** 旧哈希无法证明可见性、页码回退、讲解被替换或状态变化时，从保留的原文重建。 */
export function loadCheckpointSnapshot(
  db: Db, sessionId: string, conversationId: string, currentUserMessageId: number,
  options: { pageNumber?: number; rawOnly?: boolean } = {},
): LoadedCheckpoint {
  ensureCheckpointRow(db, sessionId, conversationId);
  const owner = db.get<{ session_id: string; conversation_id: string | null; content: string }>(
    'SELECT session_id, conversation_id, content FROM chat_messages WHERE id = ?', [currentUserMessageId],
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
  const page = options.pageNumber ?? parseMessageContent(owner.content).page ?? Infinity;
  const history = visibleHistory(db, sessionId, conversationId, currentUserMessageId, page, options.rawOnly);
  if (options.rawOnly || (checkpoint.coveredThroughMessageId !== null && checkpoint.coveredThroughMessageId >= currentUserMessageId)) {
    checkpoint = rawRebuildSnapshot(checkpoint, false);
  } else if (!sourceMetadataValid(history, checkpoint)) {
    checkpoint = rawRebuildSnapshot(checkpoint, true);
  }
  return {
    checkpoint,
    rows: checkpoint.sourceMessageCount ? history.rows.slice(checkpoint.sourceMessageCount) : history.rows,
    pendingFrom: history.pendingFrom,
  };
}

export interface CommitCheckpointInput {
  checkpoint: CheckpointSnapshot;
  currentUserMessageId: number;
  pageNumber: number;
  /** 本次追加的可见原文；旧前缀另由 checkpoint.sourceHash 校验。 */
  sourceRows: readonly HistoryRow[];
  targetThrough: number;
  generated: GeneratedCheckpoint;
  targetModel: string;
  targetContextLimit: number;
}

/** 重新投影、校验与 CAS 同一短事务完成；模型调用不持锁。 */
export function commitCheckpoint(db: Db, input: CommitCheckpointInput): void {
  db.transaction(() => writeCheckpoint(db, input));
}

function writeCheckpoint(db: Db, input: CommitCheckpointInput): void {
  const { checkpoint, sourceRows, targetThrough, generated } = input;
  const current = visibleHistory(db, checkpoint.sessionId, checkpoint.conversationId, input.currentUserMessageId, input.pageNumber);
  const sourceMessageCount = checkpoint.sourceMessageCount + sourceRows.length;
  if (!checkpoint.canUpdate || !sourceMetadataValid(current, checkpoint)
    || (current.pendingFrom !== null && targetThrough >= current.pendingFrom)
    || current.rows[sourceMessageCount - 1]?.id !== targetThrough
    || !sourceRows.every((row, index) => {
      const actual = current.rows[checkpoint.sourceMessageCount + index];
      return actual?.id === row.id && actual.role === row.role && actual.content === row.content && actual.status === row.status;
    })) {
    throw new ChatContextConflictError('压缩期间检查点原文区间发生变化。');
  }
  const sourceHash = sourceHashThrough(current.rows, sourceMessageCount);
  const coveredFrom = current.rows[0].id;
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
export function selectCompactionCutoff(rows: readonly StoredMessage[], recentTurns: number, pendingFrom: number | null = null): number | null {
  const userIds: number[] = [];
  let lastUser: number | undefined;
  let protect = pendingFrom ?? Infinity;
  let lastComplete: number | undefined;
  for (const row of rows) {
    if (row.role === 'user') {
      lastUser = row.id;
      userIds.push(row.id);
    }
    const user = row.turnStartId ?? lastUser;
    if (row.status === 'pending' || row.status === 'streaming') protect = Math.min(protect, user ?? row.id);
    else if (row.role === 'assistant' && user !== undefined) lastComplete = user;
  }
  const recent = userIds[Math.max(0, userIds.length - Math.max(1, recentTurns))];
  protect = Math.min(protect, recent ?? Infinity, lastComplete ?? Infinity);
  // 早期版本可能交错写入不同请求的 user、assistant，不在同一轮内截断。
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row.id < protect) return row.id;
    protect = Math.min(protect, row.turnStartId ?? row.id);
  }
  return null;
}

/** 摘要最多使用历史预算的三分之一，也不能挤掉保留的原文和摘要外框。 */
function checkpointLimitFor(budget: number, remaining = Infinity): number {
  return Math.min(checkpointMaxTokens(), Math.max(1, Math.floor(budget / 3)), remaining);
}

/** checkpoint 文本超限或格式过旧时需要重写（即使历史没超预算）。 */
export function checkpointNeedsRewrite(checkpoint: CheckpointSnapshot, inputBudget: number, remaining?: number): boolean {
  return Boolean(checkpoint.checkpointText) && (checkpoint.formatVersion < 2
    || estimateText(checkpoint.checkpointText) > checkpointLimitFor(inputBudget, remaining));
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

function splitSourceMessage(message: PromptSourceMessage, tokenBudget: number): [PromptSourceMessage | null, PromptSourceMessage | null] {
  const overhead = estimateMessage({ role: message.role, content: '' });
  const head = truncateToTokens(message.content, tokenBudget - overhead);
  const tail = message.content.slice(head.length);
  return [
    head ? { role: message.role, content: head } : null,
    tail ? { role: message.role, content: tail } : null,
  ];
}

export interface CompactCheckpointOptions {
  signal?: AbortSignal;
  priorCheckpoint: string;
  sourceMessages: readonly PromptSourceMessage[];
  /** 触发方的输入预算（历史预算），checkpoint 上限取其 1/3。 */
  targetInputBudget: number;
  /** 扣除必需材料、保留原文和摘要外框后的空间。 */
  remainingTokens?: number;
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
  const checkpointLimit = checkpointLimitFor(options.targetInputBudget, options.remainingTokens);
  const compactorBudget = options.compactorContextLimit - checkpointLimit - safetyMarginTokens();
  const source = options.sourceMessages;
  const prior = options.priorCheckpoint.trim();
  if (!source.length && !prior) throw new ChatContextCompactionError('没有可压缩的上下文内容。');
  // 旧摘要作为第一条来源，和新原文共用分批及结束原因校验，包括只有旧摘要的重写。
  let remainder: PromptSourceMessage | null = prior
    ? { role: 'user', content: renderPrompt(CHAT_CONTEXT_EXISTING_CHECKPOINT, { checkpoint: prior }) }
    : null;
  let rolling = '';
  let index = 0, totalInputTokens = 0, checkpointTokens = 0;
  while (remainder || index < source.length) {
    options.signal?.throwIfAborted();
    const batch: PromptSourceMessage[] = [];
    let estimatedInput = estimatePromptTokens(buildCompactionPrompt(rolling, [], checkpointLimit));
    if (estimatedInput > compactorBudget) {
      if (rolling || !source.length) throw new ChatContextCompactionError('已有 checkpoint 放不进压缩模型上下文。');
      throw new ChatContextCompactionError('压缩提示词超出模型输入预算。');
    }
    while (remainder || index < source.length) {
      const next: PromptSourceMessage = remainder ?? source[index];
      const cost = estimateMessage(next);
      if (estimatedInput + cost > compactorBudget && batch.length) break;
      if (remainder) remainder = null;
      else index += 1;
      if (estimatedInput + cost <= compactorBudget) {
        batch.push(next);
        estimatedInput += cost;
        continue;
      }
      const [head, tail] = splitSourceMessage(next, compactorBudget - estimatedInput);
      if (!head) throw new ChatContextCompactionError('单条原文无法放入压缩模型上下文。');
      batch.push(head);
      estimatedInput += estimateMessage(head);
      remainder = tail;
      break;
    }
    const prompt = buildCompactionPrompt(rolling, batch, checkpointLimit);
    const result = await options.runner({ modelName: options.modelName, ...prompt, maxTokens: checkpointLimit });
    options.signal?.throwIfAborted();
    if (result.finishReason !== 'stop') throw new ChatContextCompactionError('压缩模型返回了非法 checkpoint。');
    rolling = result.text.trim();
    if (!rolling) throw new ChatContextCompactionError('压缩模型返回了空 checkpoint。');
    checkpointTokens = estimateText(rolling);
    if (checkpointTokens > checkpointLimit) throw new ChatContextCompactionError('压缩模型返回的 checkpoint 超过上限。');
    totalInputTokens += Math.max(estimatedInput, Math.trunc(result.reportedInputTokens || 0));
  }
  return { text: rolling, modelName: options.modelName, inputTokens: totalInputTokens, checkpointTokens };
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
