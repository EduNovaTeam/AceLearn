/**
 * 对话分支树：每个提问轮是一个节点（requestId），同轮的 user / assistant 消息父节点相同；
 * conversations.branch_path_json 保存当前选中分支从根到叶的 requestId 序列（NULL = 旧库/旧客户端，
 * 仍是线性对话，不做分支过滤）。模型上下文与界面都据此只使用当前分支，其余分支的原文保留。
 */
import type { Db } from '@/server/db';
import { TOKEN_ESTIMATOR_VERSION } from '@/server/chat/tokens';

export interface ThreadRows {
  /** chat_messages 的 WHERE 片段：本会话的讲解 + 本对话当前分支的问答。 */
  clause: string;
  params: unknown[];
}

/** 解析 branch_path_json：只接受非空字符串组成的数组；不是数组或损坏时为 null（按线性处理）。 */
export function parseBranchPath(value: unknown): string[] | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    return parsed.every(item => typeof item === 'string' && item) ? parsed as string[] : null;
  } catch {
    return null;
  }
}

/** 对话当前选中的分支；null = 这个对话没有分支树（旧库/旧客户端，按线性处理）。 */
export function readBranchPath(db: Db, conversationId: string): string[] | null {
  const row = db.get<{ branch_path_json: string | null }>(
    'SELECT branch_path_json FROM conversations WHERE id = ?', [conversationId],
  );
  return row ? parseBranchPath(row.branch_path_json) : null;
}

export function writeBranchPath(db: Db, conversationId: string, path: readonly string[]): void {
  db.run('UPDATE conversations SET branch_path_json = ? WHERE id = ?', [JSON.stringify(path), conversationId]);
}

/** 一条提问轮的父节点；行不存在时为 null。 */
export function requestParent(db: Db, conversationId: string, requestId: string): string | null {
  const row = db.get<{ parent_request_id: string | null }>(
    `SELECT parent_request_id FROM messages WHERE conversation_id = ? AND request_id = ? AND kind = 'question'
     ORDER BY sequence ASC, id ASC LIMIT 1`,
    [conversationId, requestId],
  );
  return row && typeof row.parent_request_id === 'string' && row.parent_request_id ? row.parent_request_id : null;
}

export function requestExists(db: Db, conversationId: string, requestId: string): boolean {
  return Boolean(db.get(
    'SELECT 1 FROM messages WHERE conversation_id = ? AND request_id = ? AND kind = \'question\' LIMIT 1',
    [conversationId, requestId],
  ));
}

/**
 * 从根到 requestId 的链（包含它）。父节点缺失、链有环或异常长（超过 10_000 轮）时在能追溯到的位置截断。
 */
export function requestAncestry(db: Db, conversationId: string, requestId: string): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  let current: string | null = requestId;
  while (current && !seen.has(current) && path.length < 10_000) {
    if (!requestExists(db, conversationId, current)) break;
    path.push(current);
    seen.add(current);
    current = requestParent(db, conversationId, current);
  }
  return path.reverse();
}

/**
 * 选中 target 后恢复它的后代：每一步取最近更新的子节点；同毫秒时取创建序号更大的分支，直到叶子。
 * 返回 [target, ...descendants]；target 不在对话里时为 []。
 */
export function descendantPath(db: Db, conversationId: string, targetRequestId: string): string[] {
  const path = requestAncestry(db, conversationId, targetRequestId);
  if (!path.length) return [];
  const seen = new Set(path);
  let leaf = targetRequestId;
  for (;;) {
    const row = db.get<{ request_id: string }>(
      `SELECT request_id, max(updated_at) AS latest
       FROM messages WHERE conversation_id = ? AND kind = 'question' AND parent_request_id = ?
       GROUP BY request_id ORDER BY latest DESC, max(sequence) DESC, request_id DESC LIMIT 1`,
      [conversationId, leaf],
    );
    if (!row || seen.has(String(row.request_id))) break;
    leaf = String(row.request_id);
    seen.add(leaf);
    path.push(leaf);
  }
  return path;
}

/**
 * 使对话检查点失效：版本递增再清空内容。递增保证在飞压缩（拿着旧 version）的 CAS 失败，
 * 不会把旧分支写出的摘要提交到新分支；原文始终保留，之后需要再压缩。
 */
export function invalidateConversationCheckpoint(db: Db, conversationId: string, now = Date.now()): void {
  const owner = db.get<{ session_id: string }>('SELECT session_id FROM conversations WHERE id = ?', [conversationId]);
  if (!owner) return;
  db.run(
    `INSERT INTO context_checkpoints
       (conversation_id, session_id, version, format_version, checkpoint_text, source_message_count, token_estimator_version,
        created_at, updated_at)
     VALUES (?, ?, 0, 2, '', 0, ?, ?, ?)
     ON CONFLICT (conversation_id) DO NOTHING`,
    [conversationId, owner.session_id, TOKEN_ESTIMATOR_VERSION, now, now],
  );
  db.run(
    `UPDATE context_checkpoints SET
       version = version + 1,
       format_version = 0,
       checkpoint_text = '',
       covered_from_message_id = NULL,
       covered_through_message_id = NULL,
       source_message_count = 0,
       source_hash = NULL,
       compaction_model = NULL,
       last_prompt_hash = NULL,
       last_prompt_model = NULL,
       last_prompt_estimated_tokens = NULL,
       last_prompt_reported_tokens = NULL,
       last_prompt_through_message_id = NULL,
       target_model = NULL,
       target_context_limit = NULL,
       compaction_input_tokens = NULL,
       checkpoint_tokens = NULL,
       updated_at = ?
     WHERE conversation_id = ?`,
    [now, conversationId],
  );
}

/** 对话里有未结束的生成（界面消息或模型上下文）。 */
export function hasRunningMessages(db: Db, conversationId: string): boolean {
  if (db.get("SELECT 1 FROM messages WHERE conversation_id = ? AND status IN ('pending', 'streaming') LIMIT 1", [conversationId])) {
    return true;
  }
  return Boolean(db.get(
    "SELECT 1 FROM chat_messages WHERE conversation_id = ? AND status IN ('pending', 'streaming') LIMIT 1",
    [conversationId],
  ));
}

/**
 * chat_messages 的筛选条件：讲解属于整个会话（conversation_id 为空，各分支共享）；
 * 提问只取当前分支的请求。对话没有分支树（NULL）时不过滤，保持旧库与直接 /api/chat 的线性行为。
 */
export function threadRows(db: Db, sessionId: string, conversationId: string): ThreadRows {
  const path = readBranchPath(db, conversationId);
  if (!path || !path.length) {
    return { clause: 'session_id = ? AND (conversation_id IS NULL OR conversation_id = ?)', params: [sessionId, conversationId] };
  }
  return {
    clause: `session_id = ? AND (conversation_id IS NULL OR (conversation_id = ? AND
      CASE WHEN json_valid(content) THEN json_extract(content, '$.request_id') END IN (SELECT value FROM json_each(?))))`,
    params: [sessionId, conversationId, JSON.stringify(path)],
  };
}

/**
 * 直接经 /api/chat 送来的新轮（没有先经过界面消息写入）：对话已有分支树时把请求追加到当前叶，
 * 使它进入后续轮次的模型历史；没有分支树（旧库/旧客户端）时不动，保持线性。
 */
export function ensureChatRequestInBranch(db: Db, sessionId: string, conversationId: string, requestId: string): string[] | null {
  if (!conversationId || !requestId) return null;
  const row = db.get<{ branch_path_json: string | null }>(
    'SELECT branch_path_json FROM conversations WHERE id = ? AND session_id = ?', [conversationId, sessionId],
  );
  const path = row ? parseBranchPath(row.branch_path_json) : null;
  if (!path) return null;
  if (path.includes(requestId)) return path;
  const next = [...path, requestId];
  writeBranchPath(db, conversationId, next);
  return next;
}

/** old 是 next 的前缀：追加一轮时旧检查点仍然覆盖同一段原文，不必失效。 */
export function isPathPrefix(old: readonly string[], next: readonly string[]): boolean {
  return old.length <= next.length && old.every((id, index) => id === next[index]);
}
