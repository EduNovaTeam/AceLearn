/**
 * 模型上下文持久化：每个学习会话一个 chat_messages 序列（以学习会话 id 为外键），
 * 原文始终保留，checkpoint 只替换前缀，任何时刻都能从原文重建。
 * 提问的行属于某个对话（conversation_id），讲解的行属于整个会话（conversation_id 为空）：
 * 一个对话的模型上下文 = 整个会话的讲解 + 本对话的问答（见 compaction.ts 的 THREAD_ROWS）。
 */
import type { LearningMessage, RequestKind } from '@/lib/learning/types';
import type { Db, DbRow } from '@/server/db';
import { readBranchPath, requestExists } from '@/server/learning/branches';

export type ChatMessageRole = 'user' | 'assistant';
export type ChatMessageStatus = 'done' | 'streaming' | 'stopped' | 'failed';

export interface ChatMessageMeta {
  kind?: RequestKind;
  page?: number;
  requestId?: string;
  /** 直接提问时的界面叶节点，null 表示先于首个界面节点；不传给模型。 */
  branchAnchor?: string | null;
}

export interface ParsedChatMessage {
  text: string;
  kind?: RequestKind;
  page?: number;
  requestId?: string;
}

export interface AppendChatMessageInput extends ChatMessageMeta {
  sessionId: string;
  /** 提问所在的对话；讲解为 null（各对话共享）。 */
  conversationId: string | null;
  role: ChatMessageRole;
  text: string;
  status?: ChatMessageStatus;
}

export interface FinishChatMessageInput {
  text: string;
  status: ChatMessageStatus;
}

/** 组 content JSON：没有元数据时只写 text（纯文本仍可解析）。 */
export function composeChatContent(text: string, meta: ChatMessageMeta = {}): string {
  const payload: Record<string, unknown> = { text };
  if (meta.kind) payload['kind'] = meta.kind;
  if (meta.page !== undefined) payload['page'] = meta.page;
  if (meta.requestId) payload['request_id'] = meta.requestId;
  if (meta.branchAnchor !== undefined) payload['branch_anchor'] = meta.branchAnchor;
  return JSON.stringify(payload);
}

export function parseMessageContent(content: string): ParsedChatMessage {
  try {
    const value: unknown = JSON.parse(content);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { text: String(content) };
    const record = value as Record<string, unknown>;
    const text = typeof record['text'] === 'string' ? record['text'] : '';
    const kind = record['kind'] === 'explain' || record['kind'] === 'question' ? record['kind'] : undefined;
    const page = typeof record['page'] === 'number' && Number.isFinite(record['page']) ? Math.trunc(record['page']) : undefined;
    const requestId = typeof record['request_id'] === 'string' && record['request_id'] ? record['request_id'] : undefined;
    return {
      text,
      ...(kind ? { kind } : {}),
      ...(page !== undefined ? { page } : {}),
      ...(requestId ? { requestId } : {}),
    };
  } catch {
    return { text: content };
  }
}

export function appendChatMessage(db: Db, input: AppendChatMessageInput): number {
  const { lastInsertRowid } = db.run(
    'INSERT INTO chat_messages (session_id, conversation_id, role, content, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [
      input.sessionId,
      input.conversationId,
      input.role,
      composeChatContent(input.text, input),
      input.status ?? 'done',
      Date.now(),
    ],
  );
  return lastInsertRowid;
}

/** 回答结束/中断时写回正文与最终状态；保留原有元数据。 */
export function finishChatMessage(db: Db, id: number, input: FinishChatMessageInput): void {
  db.run(
    `UPDATE chat_messages SET content = json_patch(CASE WHEN json_valid(content) THEN content ELSE '{}' END,
       json_object('text', ?)), status = ? WHERE id = ?`,
    [input.text, input.status, id],
  );
}

function clientStatus(status: LearningMessage['status']): ChatMessageStatus | null {
  if (status === 'completed') return 'done';
  if (status === 'stopped') return 'stopped';
  if (status === 'error') return 'failed';
  return null;
}

/**
 * 客户端本地历史只在服务端会话还是空的时候播种一次；未结束的生成不播种。返回播种条数。
 * 客户端只发本对话的问答与讲解：问答归入本对话，讲解归整个会话。
 */
export function seedChatSessionFromClient(db: Db, sessionId: string, conversationId: string, history: LearningMessage[]): number {
  if (db.get('SELECT 1 FROM chat_messages WHERE session_id = ? LIMIT 1', [sessionId])) return 0;
  // 对话已有分支树时，客户端历史里的隐藏分支不得补回来：只播种当前分支的问答（讲解各分支共享）。
  const branch = readBranchPath(db, conversationId);
  const selected = branch && branch.length ? new Set(branch) : null;
  const pending = [...history]
    .sort((left, right) => left.sequence - right.sequence)
    .flatMap((message) => {
      const status = clientStatus(message.status);
      if (!status || (message.role !== 'user' && message.role !== 'assistant')) return [];
      if (selected && message.kind === 'question' && !selected.has(message.requestId)) return [];
      return [{ message, status }];
    });
  if (!pending.length) return 0;
  return db.transaction(() => {
    let previous: string | null = null;
    for (const { message, status } of pending) {
      let branchAnchor: string | null | undefined;
      if (!selected && message.kind === 'question') {
        if (requestExists(db, conversationId, message.requestId)) previous = message.requestId;
        else branchAnchor = previous;
      }
      appendChatMessage(db, {
        sessionId,
        conversationId: message.kind === 'question' ? conversationId : null,
        role: message.role,
        text: message.content,
        kind: message.kind,
        page: message.pageNumber,
        requestId: message.requestId,
        branchAnchor,
        status,
      });
    }
    return pending.length;
  });
}

export interface StoredChatRow extends DbRow {
  id: number;
  role: string;
  content: string;
  status: string;
}
