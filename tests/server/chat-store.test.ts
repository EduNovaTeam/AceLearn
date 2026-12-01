// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendChatMessage, finishChatMessage, parseMessageContent, seedChatSessionFromClient,
} from '@/server/chat/store';
import { createSession, newSessionInput } from '@/server/learning/store';
import type { LearningMessage } from '@/lib/learning/types';
import { createTestServer, pdfBytes, type TestServer } from './helpers';

let server: TestServer;
let sessionId: string;

beforeEach(() => {
  server = createTestServer();
  sessionId = randomUUID();
  createSession(server.db, server.dataDir, newSessionInput({
    id: sessionId, documentId: randomUUID(), title: '课件', fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 10,
  }), { content: pdfBytes() });
});
afterEach(() => server.cleanup());

describe('chat session store', () => {
  it('stores message text plus metadata and preserves it when finishing an answer', () => {
    const question = appendChatMessage(server.db, {
      sessionId, conversationId: sessionId, role: 'user', text: '为什么？', kind: 'question', page: 3, requestId: 'req-1',
    });
    const stored = server.db.get<{ content: string; status: string }>('SELECT content, status FROM chat_messages WHERE id = ?', [question]);
    expect(stored?.status).toBe('done');
    expect(parseMessageContent(String(stored?.content))).toEqual({ text: '为什么？', kind: 'question', page: 3, requestId: 'req-1' });

    const answer = appendChatMessage(server.db, {
      sessionId, conversationId: sessionId, role: 'assistant', text: '', kind: 'question', page: 3, requestId: 'req-1', status: 'streaming',
    });
    finishChatMessage(server.db, answer, { text: '因为推导成立。', status: 'done' });
    const finished = server.db.get<{ content: string; status: string }>('SELECT content, status FROM chat_messages WHERE id = ?', [answer]);
    expect(finished?.status).toBe('done');
    expect(parseMessageContent(String(finished?.content))).toEqual({ text: '因为推导成立。', kind: 'question', page: 3, requestId: 'req-1' });
  });

  it('seeds client history in sequence order with mapped statuses and only when empty', () => {
    const message = (sequence: number, role: 'user' | 'assistant', status: LearningMessage['status'], content: string, requestId = `r${sequence}`): LearningMessage => ({
      id: `m${sequence}`, documentId: 'doc', sequence, role, pageNumber: 2, kind: 'question', content, status, requestId,
    });
    const history: LearningMessage[] = [
      message(3, 'assistant', 'error', '失败的草稿', 'r2'),
      message(0, 'user', 'completed', '问题一', 'r1'),
      message(1, 'assistant', 'completed', '回答一', 'r1'),
      message(2, 'assistant', 'stopped', '半截回答', 'r2'),
      message(4, 'assistant', 'pending', '还没开始', 'r4'),
      message(5, 'assistant', 'streaming', '正在写', 'r5'),
      { ...message(6, 'assistant', 'completed', '讲解', 'r6'), kind: 'explain' },
    ];
    expect(seedChatSessionFromClient(server.db, sessionId, sessionId, history)).toBe(5);
    const rows = server.db.all<{ status: string; content: string; conversation_id: string | null }>(
      'SELECT status, content, conversation_id FROM chat_messages WHERE session_id = ? ORDER BY id', [sessionId],
    );
    expect(rows.map(row => row.status)).toEqual(['done', 'done', 'stopped', 'failed', 'done']);
    expect(rows.slice(0, 2).map(row => parseMessageContent(row.content).text)).toEqual(['问题一', '回答一']);
    // Questions belong to the conversation, explanations to the whole session.
    expect(rows.map(row => row.conversation_id)).toEqual([sessionId, sessionId, sessionId, sessionId, null]);

    expect(seedChatSessionFromClient(server.db, sessionId, sessionId, history)).toBe(0);
    expect(server.db.get<{ count: number }>('SELECT count(*) AS count FROM chat_messages WHERE session_id = ?', [sessionId])?.count).toBe(5);
  });

  it('parses legacy plain-text content without inventing metadata', () => {
    expect(parseMessageContent('纯文本老数据')).toEqual({ text: '纯文本老数据' });
    expect(parseMessageContent('{"text":"带页码","kind":"explain","page":2,"request_id":"r"}'))
      .toEqual({ text: '带页码', kind: 'explain', page: 2, requestId: 'r' });
  });
});
