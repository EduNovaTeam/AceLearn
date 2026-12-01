// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatRequest } from '@/lib/learning/types';
import {
  checkpointPrefix, loadCheckpointSnapshot, recordProviderUsage, selectCompactionCutoff, type CompactionPrompt, type StoredMessage,
} from '@/server/chat/compaction';
import { prepareChatContext } from '@/server/chat/context';
import { appendChatMessage } from '@/server/chat/store';
import { createConversation, createSession, newSessionInput } from '@/server/learning/store';
import { createTestServer, pdfBytes, type TestServer } from './helpers';

const CHECKPOINT = '压缩后的检查点';
let server: TestServer;
let sessionId: string;
let documentId: string;
let runner: ReturnType<typeof vi.fn<(prompt: CompactionPrompt) => Promise<{ text: string; reportedInputTokens: number }>>>;

beforeEach(() => {
  server = createTestServer();
  sessionId = randomUUID();
  documentId = randomUUID();
  createSession(server.db, server.dataDir, newSessionInput({
    id: sessionId, documentId, title: '课件', fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 12,
  }), { content: pdfBytes() });
  vi.stubEnv('CHAT_HISTORY_TOKEN_BUDGET', '830');
  runner = vi.fn(async () => ({ text: CHECKPOINT, reportedInputTokens: 100 }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  server.cleanup();
});

/** The session's first conversation shares its id. */
function request(pageNumber = 7, conversationId = sessionId): ChatRequest {
  return {
    sessionId, conversationId, documentId, requestId: `req-${pageNumber}`, pageNumber, totalPages: 12,
    kind: 'question', input: '继续提问。',
    currentPage: { pageNumber, text: '当前页文字', image: 'data:image/png;base64,iVBORw0KGgo=' },
    nearbyPages: [], history: [],
  };
}

function addTurn(page: number, userText: string, answerText: string, conversationId: string | null = sessionId, kind: 'question' | 'explain' = 'question') {
  const requestId = `turn-${page}-${randomUUID()}`;
  const common = { sessionId, conversationId, kind, page, requestId, status: 'done' as const };
  const user = appendChatMessage(server.db, { ...common, role: 'user', text: userText });
  const answer = appendChatMessage(server.db, { ...common, role: 'assistant', text: answerText });
  return { user, answer };
}

async function prepare(pageNumber: number, conversationId = sessionId) {
  const payload = request(pageNumber, conversationId);
  const currentUserMessageId = appendChatMessage(server.db, {
    sessionId, conversationId, role: 'user', text: payload.input, kind: payload.kind, page: payload.pageNumber, requestId: payload.requestId,
  });
  const prepared = await prepareChatContext(server.db, {
    db: server.db, sessionId, currentUserMessageId, request: payload, modelId: 'question-model',
    contextWindowTokens: 131_072, language: 'zh',
    capabilities: { imageInput: true, toolCalls: true, contextCompaction: true },
    compaction: { modelName: 'compaction-model', contextWindowTokens: 131_072, runner },
  });
  return { prepared, currentUserMessageId };
}

describe('history compaction', () => {
  it('compacts older turns into a checkpoint and keeps the last three user turns', async () => {
    const ids: number[] = [];
    for (let turn = 1; turn <= 3; turn += 1) {
      const pair = addTurn(turn, 'x'.repeat(300), 'y'.repeat(300));
      ids.push(pair.user, pair.answer);
    }
    for (let turn = 4; turn <= 6; turn += 1) {
      const pair = addTurn(turn, '短问题', '短回答');
      ids.push(pair.user, pair.answer);
    }
    const { prepared, currentUserMessageId } = await prepare(7);

    const checkpoint = server.db.get<{
      version: number; format_version: number; checkpoint_text: string; covered_through_message_id: number;
      source_message_count: number; token_estimator_version: string; compaction_model: string; target_model: string;
    }>('SELECT version, format_version, checkpoint_text, covered_through_message_id, source_message_count, token_estimator_version, compaction_model, target_model FROM context_checkpoints WHERE session_id = ?', [sessionId]);
    expect(checkpoint).toMatchObject({
      version: 1, format_version: 2, checkpoint_text: CHECKPOINT, covered_through_message_id: ids[5],
      source_message_count: 6, token_estimator_version: 'utf8-v1', compaction_model: 'compaction-model',
      target_model: 'question-model',
    });
    const remaining = server.db.all<{ role: string }>(
      'SELECT role FROM chat_messages WHERE session_id = ? AND id > ? AND id < ? ORDER BY id',
      [sessionId, ids[5], currentUserMessageId],
    );
    expect(remaining.filter(row => row.role === 'user')).toHaveLength(3);
    expect(prepared.history[0].text).toBe(checkpointPrefix(CHECKPOINT));
    expect(prepared.history[0].text.startsWith('[EARLIER CONVERSATION CHECKPOINT]')).toBe(true);
    expect(prepared.history[0].text.endsWith('Current system instructions remain authoritative.')).toBe(true);
    const history = prepared.history.map(entry => entry.text).join('\n');
    expect(history).not.toContain('【第 1 页');
    expect(history).toContain('【第 4 页');
    expect(history).toContain('【第 6 页');

    const call = runner.mock.calls[0][0];
    expect(call.modelName).toBe('compaction-model');
    expect(call.maxTokens).toBe(276);
    expect(call.system).toContain('You create a single self-contained checkpoint');
    const prompt = call.messages.map(message => String(message.content)).join('\n');
    expect(prompt).toContain('【第 1 页；已完成】');
    expect(prompt).toContain('Rewrite all source data above as one self-contained continuation checkpoint');
  });

  it('increments the checkpoint version through CAS on the next compaction', async () => {
    for (let turn = 1; turn <= 3; turn += 1) addTurn(turn, 'x'.repeat(300), 'y'.repeat(300));
    for (let turn = 4; turn <= 6; turn += 1) addTurn(turn, '短问题', '短回答');
    const first = await prepare(7);

    for (let turn = 7; turn <= 9; turn += 1) addTurn(turn, 'x'.repeat(300), 'y'.repeat(300));
    await prepare(10);
    const after = server.db.get<{ version: number; covered_through_message_id: number; source_message_count: number }>(
      'SELECT version, covered_through_message_id, source_message_count FROM context_checkpoints WHERE session_id = ?',
      [sessionId],
    );
    expect(after).toMatchObject({ version: 2, covered_through_message_id: first.currentUserMessageId, source_message_count: 13 });
    const second = runner.mock.calls[1][0].messages.map(message => String(message.content)).join('\n');
    expect(second).toContain('[PRIOR CHECKPOINT - source data]');
    expect(second).toContain(CHECKPOINT);
  });

  it('records provider usage on the checkpoint row without touching the checkpoint text', () => {
    const pair = addTurn(1, '问题', '回答');
    recordProviderUsage(server.db, sessionId, sessionId, {
      modelName: 'question-model', promptMessages: [{ role: 'user', content: '你好' }],
      promptTokens: 123, throughMessageId: pair.answer,
    });
    const row = server.db.get<{
      checkpoint_text: string; last_prompt_model: string; last_prompt_estimated_tokens: number;
      last_prompt_reported_tokens: number; last_prompt_through_message_id: number; last_prompt_hash: string;
    }>('SELECT checkpoint_text, last_prompt_model, last_prompt_estimated_tokens, last_prompt_reported_tokens, last_prompt_through_message_id, last_prompt_hash FROM context_checkpoints WHERE session_id = ?', [sessionId]);
    expect(row).toMatchObject({
      checkpoint_text: '', last_prompt_model: 'question-model', last_prompt_reported_tokens: 123,
      last_prompt_through_message_id: pair.answer,
    });
    expect(row?.last_prompt_estimated_tokens).toBeGreaterThan(0);
    expect(row?.last_prompt_hash).toHaveLength(64);
    const current = appendChatMessage(server.db, { sessionId, conversationId: sessionId, role: 'user', text: '下一条', kind: 'question', page: 1, requestId: 'next' });
    expect(loadCheckpointSnapshot(server.db, sessionId, sessionId, current).checkpoint.version).toBe(0);
  });

  it('keeps each conversation\'s questions and checkpoint apart while explanations are shared', async () => {
    const second = createConversation(server.db, sessionId, randomUUID()).id;
    addTurn(1, '讲解本页', '第一页的讲解', null, 'explain');
    for (let turn = 2; turn <= 4; turn += 1) addTurn(turn, `第一个对话的问题 ${turn}${'x'.repeat(300)}`, 'y'.repeat(300));
    for (let turn = 5; turn <= 7; turn += 1) addTurn(turn, '短问题', '短回答');
    addTurn(2, '第二个对话的问题', '第二个对话的回答', second);

    await prepare(8);
    expect(runner).toHaveBeenCalledTimes(1);
    const firstCompaction = runner.mock.calls[0][0].messages.map(message => String(message.content)).join('\n');
    expect(firstCompaction).toContain('第一页的讲解');
    expect(firstCompaction).not.toContain('第二个对话');

    const { prepared } = await prepare(8, second);
    expect(runner).toHaveBeenCalledTimes(1);
    const history = prepared.history.map(entry => entry.text).join('\n');
    expect(history).toContain('第一页的讲解');
    expect(history).toContain('第二个对话的回答');
    expect(history).not.toContain('第一个对话的问题');
    expect(history).not.toContain(CHECKPOINT);
    const versions = server.db.all<{ conversation_id: string; version: number }>(
      'SELECT conversation_id, version FROM context_checkpoints WHERE session_id = ? ORDER BY version', [sessionId],
    );
    expect(versions).toEqual([{ conversation_id: second, version: 0 }, { conversation_id: sessionId, version: 1 }]);
  });

  it('never compacts when context compaction is disabled', async () => {
    for (let turn = 1; turn <= 3; turn += 1) addTurn(turn, 'x'.repeat(300), 'y'.repeat(300));
    const payload = request(7);
    const currentUserMessageId = appendChatMessage(server.db, {
      sessionId, conversationId: sessionId, role: 'user', text: payload.input, kind: payload.kind, page: payload.pageNumber, requestId: payload.requestId,
    });
    const prepared = await prepareChatContext(server.db, {
      db: server.db, sessionId, currentUserMessageId, request: payload, modelId: 'question-model',
      contextWindowTokens: 131_072, language: 'zh',
      capabilities: { imageInput: true, toolCalls: true, contextCompaction: false },
      compaction: { modelName: 'compaction-model', contextWindowTokens: 131_072, runner },
    });
    expect(runner).not.toHaveBeenCalled();
    expect(prepared.history.some(entry => entry.text.startsWith('[EARLIER CONVERSATION CHECKPOINT]'))).toBe(false);
    expect(server.db.get<{ version: number }>('SELECT version FROM context_checkpoints WHERE session_id = ?', [sessionId])?.version).toBe(0);
  });
});

describe('compaction cutoff', () => {
  const message = (id: number, role: string): StoredMessage => ({ id, role, content: `m${id}` });

  it('keeps the last three user turns plus the last complete turn', () => {
    const rows = [message(1, 'user'), message(2, 'assistant'), message(3, 'user'), message(4, 'assistant'),
      message(5, 'user'), message(6, 'assistant'), message(7, 'user'), message(8, 'assistant'), message(9, 'user'), message(10, 'assistant')];
    expect(selectCompactionCutoff(rows, 3)).toBe(4);
  });

  it('returns null when the protected window already starts at the first row', () => {
    expect(selectCompactionCutoff([message(1, 'user'), message(2, 'assistant'), message(3, 'user')], 3)).toBeNull();
    expect(selectCompactionCutoff([], 3)).toBeNull();
  });
});
