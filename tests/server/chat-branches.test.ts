// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL } from '@/lib/settings';
import { appendChatMessage, parseMessageContent, seedChatSessionFromClient } from '@/server/chat/store';
import { loadCheckpointSnapshot } from '@/server/chat/compaction';
import { prepareChatContext } from '@/server/chat/context';
import type { EditedQuestion, MessageView } from '@/server/learning/store';
import {
  createSession, editQuestion, newSessionInput, openSession, saveMessages, selectBranch, setTotalPages,
} from '@/server/learning/store';
import { migrateChatBranchAnchors, readBranchPath, writeBranchPath } from '@/server/learning/branches';
import { deleteAttachment, readAttachment, saveAttachment } from '@/server/learning/attachments';
import { chunk, createTestServer, DONE, pdfBytes, startModelStub, textChunk, writeSse, type TestServer } from './helpers';

let server: TestServer;
let sessionId: string;
let documentId: string;
const conversationId = () => sessionId;
const REQ = {
  old: '00000000-0000-4000-8000-000000000001',
  q1: '00000000-0000-4000-8000-000000000002',
  q2: '00000000-0000-4000-8000-000000000003',
  q3: '00000000-0000-4000-8000-000000000004',
  new2: '00000000-0000-4000-8000-000000000005',
  draft: '00000000-0000-4000-8000-000000000006',
  current: '00000000-0000-4000-8000-000000000007',
  next: '00000000-0000-4000-8000-000000000008',
  explain: '00000000-0000-4000-8000-000000000009',
};

beforeEach(() => {
  server = createTestServer();
  sessionId = randomUUID();
  documentId = randomUUID();
  createSession(server.db, server.dataDir, newSessionInput({
    id: sessionId, documentId, title: '分支课件', fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 8,
  }), { content: pdfBytes() });
});
afterEach(() => server.cleanup());

interface TurnOptions {
  requestId: string;
  parent?: string | null;
  sequence: number;
  pageNumber?: number;
  question: string;
  answer: string;
  quote?: { id: string; text: string; kind: 'page' | 'answer' | 'explanation'; page: number; start: number; length: number };
  attachments?: string[];
  answerBudget?: { usedTokens: number; contextWindow: number; estimated: boolean };
}

function turn(options: TurnOptions): { userId: string; answerId: string; messages: MessageView[] } {
  const userId = randomUUID();
  const answerId = randomUUID();
  const base = { documentId, pageNumber: options.pageNumber ?? 1, kind: 'question' as const, requestId: options.requestId, conversationId: conversationId() };
  const parent = options.parent === undefined ? {} : { parentRequestId: options.parent };
  const messages: MessageView[] = [
    {
      ...base, ...parent, id: userId, sequence: options.sequence, role: 'user', content: options.question, status: 'completed',
      ...(options.quote ? { quotes: [options.quote] } : {}), ...(options.attachments?.length ? { attachments: options.attachments } : {}),
    },
    {
      ...base, ...parent, id: answerId, sequence: options.sequence + 1, role: 'assistant', content: options.answer, status: 'completed',
      ...(options.answerBudget ? { budget: options.answerBudget } : {}),
    },
  ];
  saveMessages(server.db, sessionId, messages);
  return { userId, answerId, messages };
}

function messages(): MessageView[] {
  return openSession(server.db, server.dataDir, sessionId)?.messages ?? [];
}

/** The edit leaves its answer pending (the UI streams it); mark it complete before switching branches. */
function finish(edited: EditedQuestion): void {
  if (edited.answer) saveMessages(server.db, sessionId, [{ ...edited.answer, content: '生成完成', status: 'completed' }]);
}

function path(): string[] | null {
  return readBranchPath(server.db, conversationId());
}

describe('question branches', () => {
  it('links new linear turns before the first edit and retains earlier history when editing the second question', () => {
    turn({ requestId: REQ.q1, sequence: 0, question: '第一问', answer: '第一答' });
    const second = turn({ requestId: REQ.q2, sequence: 2, question: '第二问', answer: '第二答' });
    expect(path()).toBeNull();
    expect(messages().find(message => message.id === second.userId)?.parentRequestId).toBe(REQ.q1);
    const edited = editQuestion(server.db, sessionId, conversationId(), second.userId, '修改第二问');
    expect(edited.branchPath).toEqual([REQ.q1, edited.requestId]);
    expect(edited.user!.sequence).toBeGreaterThan(second.messages[1].sequence);
    finish(edited);
    expect(selectBranch(server.db, sessionId, conversationId(), edited.user!.id, REQ.q2)).toEqual([REQ.q1, REQ.q2]);
    expect(messages().filter(message => message.role === 'user').map(message => message.requestId)).toEqual([REQ.q1, REQ.q2, edited.requestId]);
  });

  it('refuses edits on pages lost after relinking, without leaving a pending turn or changing branches', async () => {
    const last = turn({ requestId: REQ.q1, parent: null, sequence: 0, pageNumber: 2, question: '末页问题', answer: '末页回答' });
    const lost = turn({ requestId: REQ.q2, parent: REQ.q1, sequence: 2, pageNumber: 3, question: '旧问题', answer: '旧回答' });
    const original = messages();
    setTotalPages(server.db, sessionId, 2);
    const response = await server.app.request(`/api/learning/sessions/${sessionId}/conversations/${conversationId()}/questions/${lost.userId}/edit`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '修改旧问题' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: '页码无效。' });
    expect(path()).toEqual([REQ.q1, REQ.q2]);
    expect(messages()).toEqual(original);
    const edited = editQuestion(server.db, sessionId, conversationId(), last.userId, '仍可提问');
    expect(edited.user?.pageNumber).toBe(2);
    finish(edited);
    expect(selectBranch(server.db, sessionId, conversationId(), edited.user!.id, REQ.q1)).toEqual([REQ.q1, REQ.q2]);
  });

  it('refuses to create an edited turn if its answer sequence could not be saved', () => {
    const first = turn({ requestId: REQ.q1, parent: null, sequence: 999_997, question: '原问题', answer: '原回答' });
    const last = editQuestion(server.db, sessionId, conversationId(), first.userId, '可保存的修改');
    finish(last);
    expect(messages().at(-1)).toMatchObject({ status: 'completed', sequence: 1_000_000 });
    expect(() => editQuestion(server.db, sessionId, conversationId(), first.userId, '无法保存的修改')).toThrow('消息内容无效。');
    expect(path()).toEqual([last.requestId]);
    expect(selectBranch(server.db, sessionId, conversationId(), last.user!.id, REQ.q1)).toEqual([REQ.q1]);
  });

  it('rejects editing while the model is still running instead of merely relabelling the old stream', () => {
    const first = turn({ requestId: REQ.q1, sequence: 0, question: '原问', answer: '' });
    const pending = appendChatMessage(server.db, { sessionId, conversationId: conversationId(), role: 'assistant', text: '', status: 'streaming', kind: 'question', requestId: REQ.q1 });
    expect(() => editQuestion(server.db, sessionId, conversationId(), first.userId, '新问')).toThrow('回答正在生成');
    expect(server.db.get<{ status: string }>('SELECT status FROM chat_messages WHERE id = ?', [pending])?.status).toBe('streaming');
    expect(messages()).toHaveLength(2);
  });
  it('edits only the question text, keeping page, quotes, screenshots and every old row', () => {
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const shot = saveAttachment(server.db, server.dataDir, sessionId, png);
    const quote = { id: REQ.q1, text: '讲义原文', kind: 'page' as const, page: 2, start: 3, length: 4 };
    const first = turn({
      requestId: REQ.old, parent: null, sequence: 0, question: '旧问题', answer: '旧回答', quote, attachments: [shot.id],
    });
    expect(path()).toEqual([REQ.old]);

    const edited = editQuestion(server.db, sessionId, conversationId(), first.userId, '新问题');
    expect(edited.changed).toBe(true);
    expect(edited.requestId).toBeTruthy();
    expect(edited.branchPath).toEqual([edited.requestId]);
    expect(edited.user).toMatchObject({
      role: 'user', kind: 'question', content: '新问题', pageNumber: 1, requestId: edited.requestId,
      quotes: [quote], attachments: [shot.id],
    });
    expect(edited.answer).toMatchObject({ role: 'assistant', content: '', status: 'pending', requestId: edited.requestId });
    expect(edited.user).not.toHaveProperty('parentRequestId');
    const all = messages();
    expect(all.find(message => message.id === first.userId)).toMatchObject({ content: '旧问题', requestId: REQ.old });
    expect(all.find(message => message.id === first.answerId)).toMatchObject({ content: '旧回答', status: 'completed' });
    expect(all.filter(message => message.requestId === REQ.old)).toHaveLength(2);

    // 文字没变、空、超长：都不建分支。
    const unchanged = editQuestion(server.db, sessionId, conversationId(), first.userId, '旧问题');
    expect(unchanged.changed).toBe(false);
    expect(unchanged.branchPath).toEqual([edited.requestId]);
    expect(() => editQuestion(server.db, sessionId, conversationId(), first.userId, '   '))
      .toThrow('消息内容无效。');
    expect(() => editQuestion(server.db, sessionId, conversationId(), first.userId, 'x'.repeat(4001)))
      .toThrow('消息内容无效。');
    expect(messages()).toHaveLength(4);
  });

  it('branches on quote or screenshot changes alone, preserves old attachments and restores both variants', () => {
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const oldShot = saveAttachment(server.db, server.dataDir, sessionId, png);
    const newShot = saveAttachment(server.db, server.dataDir, sessionId, png);
    const quote = { id: 'old-quote', text: '原引用', kind: 'page' as const, page: 2, start: 0, length: 3 };
    const first = turn({ requestId: REQ.old, parent: null, sequence: 0, question: '同一个问题', answer: '旧答', quote, attachments: [oldShot.id] });
    const edited = editQuestion(server.db, sessionId, conversationId(), first.userId, '同一个问题', { quotes: [], attachments: [newShot.id] });
    expect(edited.changed).toBe(true);
    expect(edited.user).toMatchObject({ pageNumber: 1, content: '同一个问题', attachments: [newShot.id] });
    expect(edited.user!.quotes ?? []).toEqual([]);
    finish(edited);
    expect(messages().find(message => message.id === first.userId)).toMatchObject({ quotes: [quote], attachments: [oldShot.id] });
    expect(() => deleteAttachment(server.db, server.dataDir, sessionId, oldShot.id)).toThrow('截图已随问题发送');
    expect(readAttachment(server.db, server.dataDir, sessionId, oldShot.id)).not.toBeNull();
    expect(selectBranch(server.db, sessionId, conversationId(), edited.user!.id, REQ.old)).toEqual([REQ.old]);
    const onlyQuote = editQuestion(server.db, sessionId, conversationId(), first.userId, '同一个问题', { quotes: [{ ...quote, id: 'new-quote', text: '新引用' }] });
    expect(onlyQuote.user).toMatchObject({ quotes: [{ id: 'new-quote', text: '新引用' }], attachments: [oldShot.id] });
    finish(onlyQuote);
    const cleared = editQuestion(server.db, sessionId, conversationId(), onlyQuote.user!.id, '同一个问题', { quotes: [], attachments: [] });
    expect(cleared.changed).toBe(true);
    expect(cleared.user!.attachments ?? []).toEqual([]);
    expect(cleared.user!.quotes ?? []).toEqual([]);
  });

  it('rejects foreign/missing screenshots and invalid or excessive quotes before creating a branch', () => {
    const first = turn({ requestId: REQ.old, parent: null, sequence: 0, question: '原问题', answer: '旧答' });
    const foreignSession = randomUUID();
    createSession(server.db, server.dataDir, newSessionInput({ id: foreignSession, documentId: randomUUID(), title: '另一个课件', fileName: 'other.pdf', fileType: 'pdf', totalPages: 1 }), { content: pdfBytes() });
    const foreignShot = saveAttachment(server.db, server.dataDir, foreignSession, Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]));
    const quote = { id: 'q', text: '引用', kind: 'page', page: 1, start: 0, length: 2 };
    for (const selection of [{ attachments: [foreignShot.id] }, { attachments: [randomUUID()] },
      { attachments: Array(11).fill(foreignShot.id) }, { quotes: [{ ...quote, page: 9 }] }, { quotes: Array(21).fill(quote) }]) {
      expect(() => editQuestion(server.db, sessionId, conversationId(), first.userId, '新问题', selection)).toThrow();
      expect(messages()).toHaveLength(2);
      expect(path()).toEqual([REQ.old]);
    }
  });

  it('switches sibling branches, restores the latest descendant, and persists the selection', () => {
    const q1 = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '问题一', answer: '回答一' });
    const q2 = turn({ requestId: REQ.q2, parent: REQ.q1, sequence: 2, question: '问题二', answer: '回答二' });
    expect(path()).toEqual([REQ.q1, REQ.q2]);

    const edited = editQuestion(server.db, sessionId, conversationId(), q1.userId, '问题一（改）');
    expect(edited.branchPath).toEqual([edited.requestId]);
    finish(edited);
    const followUp = turn({
      requestId: REQ.q3, parent: edited.requestId, sequence: 4, question: '改后追问', answer: '改后回答',
    });
    expect(path()).toEqual([edited.requestId, REQ.q3]);

    // 切回旧分支：旧回答与其后续轮一起恢复。
    expect(selectBranch(server.db, sessionId, conversationId(), q1.userId, REQ.q1)).toEqual([REQ.q1, REQ.q2]);
    expect(path()).toEqual([REQ.q1, REQ.q2]);
    const restoredOld = openSession(server.db, server.dataDir, sessionId);
    expect(restoredOld?.conversations[0]).toMatchObject({ branchPath: [REQ.q1, REQ.q2] });
    expect(restoredOld?.messages.filter(message => message.requestId === REQ.q2)).toHaveLength(2);

    // 再切回新分支：恢复它的后续轮。
    expect(selectBranch(server.db, sessionId, conversationId(), edited.user!.id as string, edited.requestId as string)).toEqual([edited.requestId, REQ.q3]);
    expect(path()).toEqual([edited.requestId, REQ.q3]);
    expect(openSession(server.db, server.dataDir, sessionId)?.conversations[0])
      .toMatchObject({ branchPath: [edited.requestId, REQ.q3] });
    expect(selectBranch(server.db, sessionId, conversationId(), q2.userId, REQ.q2)).toEqual([REQ.q1, REQ.q2]);
    expect(openSession(server.db, server.dataDir, sessionId)?.conversations[0]).toMatchObject({ branchPath: [REQ.q1, REQ.q2] });
    // 旧选择持久化（刷新后打开同一会话仍是这条分支）。
    expect(openSession(server.db, server.dataDir, sessionId)?.conversations[0]?.branchPath).toEqual([REQ.q1, REQ.q2]);
    expect(followUp.messages).toHaveLength(2);
  });

  it('supports nested edits and exposes sibling request ids at each position', () => {
    const q1 = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '问题一', answer: '回答一' });
    const q2 = turn({ requestId: REQ.q2, parent: REQ.q1, sequence: 2, question: '问题二', answer: '回答二' });
    const edited = editQuestion(server.db, sessionId, conversationId(), q2.userId, '问题二（改）');
    finish(edited);
    const replaced = editQuestion(server.db, sessionId, conversationId(), edited.user!.id as string, '问题二（再改）');
    finish(replaced);
    expect(replaced.branchPath).toEqual([REQ.q1, replaced.requestId]);
    expect(path()).toEqual([REQ.q1, replaced.requestId]);
    // 被替换的中间轮仍保留（旧回答与后续轮不删）。
    expect(messages().filter(message => message.requestId === REQ.q2)).toHaveLength(2);
    expect(messages().filter(message => message.requestId === edited.requestId)).toHaveLength(2);
    expect(messages().filter(message => message.requestId === replaced.requestId)).toHaveLength(2);
    // q2 / edited / replaced 同父（q1）：三个兄弟；q1 是根。
    expect(selectBranch(server.db, sessionId, conversationId(), replaced.user!.id as string, REQ.q2))
      .toEqual([REQ.q1, REQ.q2]);
    expect(selectBranch(server.db, sessionId, conversationId(), q2.userId, edited.requestId))
      .toEqual([REQ.q1, edited.requestId]);
    // 选中根时恢复它最近更新的后代（replaced 是最后编辑的兄弟）。
    expect(selectBranch(server.db, sessionId, conversationId(), q1.userId, REQ.q1))
      .toEqual([REQ.q1, replaced.requestId]);
  });

  it('breaks equal update timestamps by creation order, while newer updates still take precedence', () => {
    const root = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '根问题', answer: '根回答' });
    // The older sibling deliberately has the lexicographically larger UUID.
    turn({ requestId: REQ.q3, parent: REQ.q1, sequence: 2, question: '较早分支', answer: '较早回答' });
    turn({ requestId: REQ.q2, parent: REQ.q1, sequence: 4, question: '较晚分支', answer: '较晚回答' });
    server.db.run('UPDATE messages SET updated_at = ? WHERE conversation_id = ?', [1000, conversationId()]);
    expect(selectBranch(server.db, sessionId, conversationId(), root.userId, REQ.q1)).toEqual([REQ.q1, REQ.q2]);
    expect(openSession(server.db, server.dataDir, sessionId)?.conversations[0]?.branchPath).toEqual([REQ.q1, REQ.q2]);
    server.db.run('UPDATE messages SET updated_at = ? WHERE conversation_id = ? AND request_id = ?', [1001, conversationId(), REQ.q3]);
    expect(selectBranch(server.db, sessionId, conversationId(), root.userId, REQ.q1)).toEqual([REQ.q1, REQ.q3]);
  });

  it('limits the model history to the selected branch while shared explanations stay', async () => {
    const q1 = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '旧问题一', answer: '旧回答一' });
    turn({ requestId: REQ.q2, parent: REQ.q1, sequence: 2, question: '旧问题二', answer: '旧回答二' });
    const edited = editQuestion(server.db, sessionId, conversationId(), q1.userId, '新问题一');
    expect(edited.branchPath).toEqual([edited.requestId]);

    const common = { sessionId, conversationId: conversationId(), kind: 'question' as const, page: 1 };
    for (const [requestId, text] of [
      [REQ.q1, '旧问题一'], [REQ.q1, '旧回答一'], [REQ.q2, '旧问题二'], [REQ.q2, '旧回答二'],
      [edited.requestId as string, '新问题一'], [edited.requestId as string, '新回答一'],
      [REQ.new2, '新问题二'], [REQ.new2, '新回答二'],
    ]) {
      appendChatMessage(server.db, { ...common, role: text.startsWith('旧问题') || text.startsWith('新问题') ? 'user' : 'assistant', text, requestId });
    }
    appendChatMessage(server.db, { sessionId, conversationId: null, role: 'assistant', text: '全分支共享的讲解', kind: 'explain', page: 1, requestId: REQ.explain });
    const current = appendChatMessage(server.db, {
      ...common, role: 'user', text: '当前提问', requestId: REQ.current,
    });
    const prepared = await prepareChatContext(server.db, {
      db: server.db, sessionId, currentUserMessageId: current,
      request: {
        sessionId, conversationId: conversationId(), documentId, requestId: REQ.current, pageNumber: 1, totalPages: 8,
        kind: 'question', input: '当前提问', currentPage: { pageNumber: 1, text: '本页文字' }, nearbyPages: [], history: [],
      },
      modelId: 'question-model', contextWindowTokens: 131_072, language: 'zh',
      capabilities: { imageInput: false, toolCalls: true, contextCompaction: false },
    });
    const history = prepared.history.map(entry => entry.text).join('\n');
    expect(history).toContain('全分支共享的讲解');
    expect(history).toContain('新问题一');
    expect(history).toContain('新回答一');
    expect(history).not.toContain('旧问题一');
    expect(history).not.toContain('旧回答二');
    // 这条分支上追加的新轮（已经是当前分支的叶）进入历史；隐藏分支仍不进入。
    const follow = turn({ requestId: REQ.new2, parent: edited.requestId, sequence: 4, question: '新问题二', answer: '新回答二' });
    const next = appendChatMessage(server.db, { ...common, role: 'user', text: '继续问', requestId: REQ.next });
    const after = await prepareChatContext(server.db, {
      db: server.db, sessionId, currentUserMessageId: next,
      request: {
        sessionId, conversationId: conversationId(), documentId, requestId: REQ.next, pageNumber: 1, totalPages: 8,
        kind: 'question', input: '继续问', currentPage: { pageNumber: 1, text: '本页文字' }, nearbyPages: [], history: [],
      },
      modelId: 'question-model', contextWindowTokens: 131_072, language: 'zh',
      capabilities: { imageInput: false, toolCalls: true, contextCompaction: false },
    });
    const extended = after.history.map(entry => entry.text).join('\n');
    expect(extended).toContain('新问题二');
    expect(extended).not.toContain('旧问题一');
    expect(extended).not.toContain('旧回答二');
    expect(follow.messages).toHaveLength(2);
  });

  it('keeps direct /api/chat turns in their model branch without exposing a non-resumable UI parent', async () => {
    const stub = await startModelStub((_body, index, res) => writeSse(res, [textChunk(`答复-${index}`), chunk({}, 'stop'), DONE]));
    try {
      server.settings.patch({
        models: [{ ...DEFAULT_MODEL, baseUrl: stub.url, apiKey: 'test-key', model: 'test-model', toolCalls: false }],
        capabilities: { memory: false, personalization: false },
      });
      const post = (requestId: string, input: string, history: unknown[] = []) => server.app.request('/api/chat', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId, conversationId: conversationId(), documentId, requestId, pageNumber: 1, totalPages: 8, kind: 'question', input,
          currentPage: { pageNumber: 1, text: '课件原文' }, nearbyPages: [], history,
        }),
      });
      const ask = async (requestId: string, input: string, history?: unknown[]) => {
        const response = await post(requestId, input, history);
        expect(response.status).toBe(200);
        expect(await response.text()).toContain('答复-');
        await vi.waitFor(() => expect(server.db.get('SELECT role, status FROM chat_messages ORDER BY id DESC LIMIT 1'))
          .toEqual({ role: 'assistant', status: 'done' }));
        return JSON.stringify(stub.requests.at(-1)!.body['messages']);
      };
      await ask('before-ui', '第一条直问', [{
        id: 'seed', documentId, sequence: 0, role: 'user', kind: 'question', pageNumber: 1,
        requestId: 'imported', content: '首轮带入的历史', status: 'completed',
      }]);
      const root = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '原问题', answer: '原回答' });
      await ask('external', '旧分支直问');
      await ask(REQ.draft, '合法 UUID 直问');
      const reopened = openSession(server.db, server.dataDir, sessionId)!;
      const selected = reopened.conversations[0].branchPath!;
      expect(selected).toEqual([REQ.q1]);
      turn({ requestId: REQ.q2, parent: selected.at(-1), sequence: 2, question: '界面追问', answer: '界面回答' });
      const followUp = await ask(REQ.q2, '界面追问');
      expect(path()).toEqual([REQ.q1, REQ.q2]);
      for (const text of ['首轮带入的历史', '第一条直问', '旧分支直问', '合法 UUID 直问', '答复-1', '答复-2']) {
        expect(followUp).toContain(text);
      }
      const edited = editQuestion(server.db, sessionId, conversationId(), root.userId, '另一个分支');
      finish(edited);
      expect((await post(REQ.q2, '迟到的隐藏分支请求')).status).toBe(409);
      expect(stub.requests).toHaveLength(4);
      const sibling = await ask('external', '新分支直问');
      expect(sibling).toContain('第一条直问');
      for (const text of ['旧分支直问', '合法 UUID 直问', '答复-1', '答复-2', '界面追问']) expect(sibling).not.toContain(text);
      expect(selectBranch(server.db, sessionId, conversationId(), edited.user!.id, REQ.q1)).toEqual([REQ.q1, REQ.q2]);
      const restored = await ask('after-switch', '切回后追问');
      expect(restored).toContain('旧分支直问');
      expect(restored).toContain('答复-2');
      expect(restored).not.toContain('新分支直问');
      expect(restored).not.toContain('答复-4');
    } finally {
      await stub.close();
    }
  });

  it('keeps direct-only legacy history when the first UI question starts a branch', () => {
    const common = { sessionId, conversationId: conversationId(), kind: 'question' as const, page: 1 };
    appendChatMessage(server.db, { ...common, role: 'user', requestId: 'direct', text: '从前的问题' });
    appendChatMessage(server.db, { ...common, role: 'assistant', requestId: 'direct', text: '从前的回答' });
    server.db.transaction(() => migrateChatBranchAnchors(server.db));
    turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '界面提问', answer: '界面回答' });
    const next = appendChatMessage(server.db, { ...common, role: 'user', requestId: REQ.q1, text: '界面提问' });
    expect(loadCheckpointSnapshot(server.db, sessionId, conversationId(), next).rows.map(row => parseMessageContent(row.content).text))
      .toEqual(['从前的问题', '从前的回答']);
  });

  it('keeps direct turns from an old linear chat on the original line after editing', () => {
    const first = turn({ requestId: REQ.q1, sequence: 0, question: '首问', answer: '首答' });
    const common = { sessionId, conversationId: conversationId(), kind: 'question' as const, page: 1 };
    appendChatMessage(server.db, { ...common, role: 'user', requestId: REQ.q1, text: '首问' });
    appendChatMessage(server.db, { ...common, role: 'user', requestId: 'direct', text: '直接追问' });
    server.db.transaction(() => migrateChatBranchAnchors(server.db));
    const edited = editQuestion(server.db, sessionId, conversationId(), first.userId, '新问题');
    finish(edited);
    const current = appendChatMessage(server.db, { ...common, role: 'user', requestId: edited.requestId, text: '新问题' });
    expect(loadCheckpointSnapshot(server.db, sessionId, conversationId(), current).rows).toEqual([]);
    selectBranch(server.db, sessionId, conversationId(), edited.user!.id, REQ.q1);
    const next = appendChatMessage(server.db, { ...common, role: 'user', requestId: REQ.next, text: '继续原分支' });
    expect(loadCheckpointSnapshot(server.db, sessionId, conversationId(), next).rows.map(row => parseMessageContent(row.content).text))
      .toEqual(['首问', '直接追问']);
  });

  it('repairs legacy context-only leaves and keeps their history isolated when the UI resumes', () => {
    const root = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '原问题', answer: '原回答' });
    const common = { sessionId, conversationId: conversationId(), kind: 'question' as const, page: 1 };
    for (const requestId of ['old-external', REQ.draft]) {
      appendChatMessage(server.db, { ...common, role: 'user', requestId, text: `历史-${requestId}` });
      appendChatMessage(server.db, { ...common, role: 'assistant', requestId, text: `回答-${requestId}` });
    }
    writeBranchPath(server.db, conversationId(), [REQ.q1, 'old-external', REQ.draft]);
    server.db.transaction(() => migrateChatBranchAnchors(server.db));
    const parent = openSession(server.db, server.dataDir, sessionId)!.conversations[0].branchPath!.at(-1);
    expect(parent).toBe(REQ.q1);
    turn({ requestId: REQ.q2, parent, sequence: 2, question: '继续提问', answer: '回答' });
    const next = appendChatMessage(server.db, { ...common, role: 'user', text: '继续提问', requestId: REQ.q2 });
    const history = () => loadCheckpointSnapshot(server.db, sessionId, conversationId(), next).rows.map(row => parseMessageContent(row.content).text);
    expect(history()).toEqual(['历史-old-external', '回答-old-external', `历史-${REQ.draft}`, `回答-${REQ.draft}`]);
    const edited = editQuestion(server.db, sessionId, conversationId(), root.userId, '新分支');
    finish(edited);
    expect(history()).toEqual([]);
    expect(selectBranch(server.db, sessionId, conversationId(), edited.user!.id, REQ.q1)).toEqual([REQ.q1, REQ.q2]);
    expect(history()).toContain('回答-old-external');
  });

  it('invalidates the checkpoint with a version bump when switching branches, so old summaries cannot leak', () => {
    const q1 = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '问题一', answer: '回答一' });
    const edited = editQuestion(server.db, sessionId, conversationId(), q1.userId, '问题一（改）');
    finish(edited);
    server.db.run(
      `UPDATE context_checkpoints SET version = 5, format_version = 2, checkpoint_text = '旧分支摘要',
         covered_from_message_id = 1, covered_through_message_id = 2, source_message_count = 2, source_hash = 'old'
       WHERE conversation_id = ?`,
      [conversationId()],
    );
    selectBranch(server.db, sessionId, conversationId(), edited.user?.id as string, REQ.q1);
    const row = server.db.get<{
      version: number; checkpoint_text: string; covered_through_message_id: number | null; source_message_count: number;
    }>('SELECT version, checkpoint_text, covered_through_message_id, source_message_count FROM context_checkpoints WHERE conversation_id = ?', [conversationId()]);
    expect(row).toEqual({ version: 6, checkpoint_text: '', covered_through_message_id: null, source_message_count: 0 });
    const current = appendChatMessage(server.db, {
      sessionId, conversationId: conversationId(), role: 'user', text: '当前提问', kind: 'question', page: 1, requestId: REQ.current,
    });
    expect(loadCheckpointSnapshot(server.db, sessionId, conversationId(), current).checkpoint.checkpointText).toBe('');
  });

  it('round-trips answer budgets and preserves them across later content updates', () => {
    const budget = { usedTokens: 45_678, contextWindow: 131_072, estimated: true };
    const q = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '问题', answer: '回答', answerBudget: budget });
    const answer = messages().find(message => message.id === q.answerId);
    expect(answer?.budget).toEqual(budget);

    const updated = { ...q.messages[1], content: '回答完成', status: 'stopped' as const };
    saveMessages(server.db, sessionId, [updated]);
    expect(messages().find(message => message.id === q.answerId)).toMatchObject({ content: '回答完成', status: 'stopped', budget });

    const rebound = { ...q.messages[1], content: '回答完成', status: 'stopped' as const, budget: { ...budget, usedTokens: 50_000, estimated: false } };
    saveMessages(server.db, sessionId, [rebound]);
    expect(messages().find(message => message.id === q.answerId)?.budget).toEqual({ ...budget, usedTokens: 50_000, estimated: false });
  });

  it('refuses to switch branches while an answer is running and accepts the switch after it stops', () => {
    const q1 = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '问题一', answer: '回答一' });
    const edited = editQuestion(server.db, sessionId, conversationId(), q1.userId, '问题一（改）');
    finish(edited);
    const pending = turn({ requestId: REQ.draft, parent: edited.requestId, sequence: 4, question: '追问', answer: '' });
    server.db.run("UPDATE messages SET status = 'streaming' WHERE id = ?", [pending.answerId]);
    expect(() => selectBranch(server.db, sessionId, conversationId(), q1.userId, REQ.q1))
      .toThrow('回答正在生成，请先停止回答再切换分支。');
    server.db.run("UPDATE messages SET status = 'stopped' WHERE id = ?", [pending.answerId]);
    expect(selectBranch(server.db, sessionId, conversationId(), q1.userId, REQ.q1)).toEqual([REQ.q1]);
  });

  it('does not reseed hidden branches from client history once a branch tree exists', () => {
    const q1 = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '旧问题一', answer: '旧回答一' });
    const q2 = turn({ requestId: REQ.q2, parent: REQ.q1, sequence: 2, question: '旧问题二', answer: '旧回答二' });
    const edited = editQuestion(server.db, sessionId, conversationId(), q1.userId, '新问题一');
    const explanation = {
      id: randomUUID(), documentId, sequence: 4, role: 'assistant' as const, pageNumber: 1, kind: 'explain' as const,
      content: '共享讲解', status: 'completed' as const, requestId: 'explain',
    };
    const seeded = seedChatSessionFromClient(server.db, sessionId, conversationId(), [
      ...q1.messages, ...q2.messages,
      ...(edited.user ? [edited.user] : []), ...(edited.answer ? [edited.answer] : []), explanation,
    ]);
    // 新分支的提问已写入、回答还在 pending（不播种）；共享讲解保留。
    expect(seeded).toBe(2);
    const texts = server.db.all<{ content: string; conversation_id: string | null }>(
      'SELECT content, conversation_id FROM chat_messages ORDER BY id',
    ).map(row => row.content);
    expect(texts.join('\n')).toContain('新问题一');
    expect(texts.join('\n')).toContain('共享讲解');
    expect(texts.join('\n')).not.toContain('旧问题一');
    expect(texts.join('\n')).not.toContain('旧回答二');
  });

  it('exposes the edit and branch endpoints over HTTP', async () => {
    const q1 = turn({ requestId: REQ.q1, parent: null, sequence: 0, question: '问题一', answer: '回答一' });
    const call = (pathname: string, body: unknown) => server.app.request(pathname, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const edited = await call(
      `/api/learning/sessions/${sessionId}/conversations/${conversationId()}/questions/${q1.userId}/edit`,
      { text: '问题一（改）', quotes: [{ id: 'http-quote', text: '引用文字', kind: 'page', page: 2, start: 0, length: 4 }], attachments: [] },
    );
    expect(edited.status).toBe(200);
    const body = await edited.json() as {
      changed: boolean; requestId: string; branchPath: string[]; user: MessageView; answer: MessageView;
    };
    expect(body.changed).toBe(true);
    expect(body.branchPath).toEqual([body.requestId]);
    expect(body.user).toMatchObject({ content: '问题一（改）', quotes: [{ id: 'http-quote', text: '引用文字' }] });
    finish({ changed: true, requestId: body.requestId, branchPath: body.branchPath, user: body.user, answer: body.answer });

    const switched = await server.app.request(
      `/api/learning/sessions/${sessionId}/conversations/${conversationId()}/branch`,
      { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messageId: q1.userId, requestId: REQ.q1 }) },
    );
    expect(switched.status).toBe(200);
    expect((await switched.json() as { branchPath: string[] }).branchPath).toEqual([REQ.q1]);
  });
});
