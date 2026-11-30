// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendChatMessage } from '@/server/chat/store';
import { createTestServer, documentFile, pdfBytes, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => server.cleanup());

async function upload(overrides: Record<string, unknown> = {}, content: Uint8Array = pdfBytes()) {
  const meta = {
    id: randomUUID(), documentId: randomUUID(), title: '第一课.pdf', fileName: '第一课.pdf', fileType: 'pdf', totalPages: 3,
    ...overrides,
  };
  const form = new FormData();
  form.set('session', JSON.stringify(meta));
  form.set('file', new Blob([content as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), String(meta.fileName));
  const response = await server.app.request('/api/learning/sessions', { method: 'POST', body: form });
  return { response, meta };
}

interface OpenedBody { workspace: Record<string, unknown>; messages: unknown[] }

async function opened(sessionId: string): Promise<OpenedBody> {
  const response = await server.app.request(`/api/learning/sessions/${sessionId}`);
  return response.json() as Promise<OpenedBody>;
}

function message(documentId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(), documentId, sequence: 0, role: 'user', pageNumber: 1, kind: 'question', content: '本页讲什么？',
    status: 'completed', requestId: randomUUID(), ...overrides,
  };
}

describe('learning storage routes', () => {
  it('stores the uploaded courseware on disk and returns it with workspace metadata', async () => {
    const { response, meta } = await upload();
    expect(response.status).toBe(200);
    expect((await response.json() as { session: unknown }).session).toMatchObject({ id: meta.id, title: '第一课.pdf', customTitle: false });
    expect(existsSync(documentFile(server.dataDir, String(meta.id)))).toBe(true);

    const file = await server.app.request(`/api/learning/sessions/${meta.id}/file`);
    expect(file.headers.get('content-type')).toBe('application/pdf');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdfBytes());

    const body = await opened(String(meta.id));
    expect(body.workspace).toEqual({
      sessionId: meta.id, documentId: meta.documentId, fileName: '第一课.pdf', fileType: 'pdf',
      fileSize: pdfBytes().length, totalPages: 3, currentPage: 1,
    });
    expect(body.messages).toEqual([]);
    expect((await (await server.app.request('/api/learning/sessions')).json() as { sessions: unknown[] }).sessions).toHaveLength(1);
  });

  it('rejects content that does not match the declared type, invalid metadata and a reused session id', async () => {
    expect((await upload({}, new TextEncoder().encode('not a pdf'))).response.status).toBe(400);
    expect((await upload({ fileType: 'pptx' })).response.status).toBe(400);
    expect((await upload({ totalPages: 0 })).response.status).toBe(400);
    const nameless = await upload({ title: '   ' });
    expect(nameless.response.status).toBe(400);
    expect((await nameless.response.json() as { error: string }).error).toBe('会话名称需为 1～80 个字符。');
    const { meta } = await upload();
    expect((await upload({ id: meta.id })).response.status).toBe(409);
    expect((await (await server.app.request('/api/learning/sessions')).json() as { sessions: unknown[] }).sessions).toHaveLength(1);
  });

  it('saves messages with quotes and stops unfinished ones on start-up', async () => {
    const { meta } = await upload();
    const quote = { id: 'q1', text: '定义', kind: 'page', page: 2, start: 3, length: 2 };
    const question = message(String(meta.documentId), { quotes: [quote] });
    const answer = message(String(meta.documentId), { role: 'assistant', sequence: 1, content: '', status: 'pending', requestId: question.requestId });
    const put = (messages: unknown[]) => server.app.request(`/api/learning/sessions/${meta.id}/messages`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
    });
    expect((await put([question, answer])).status).toBe(200);
    expect((await put([{ ...answer, content: '回答进行中', status: 'streaming' }])).status).toBe(200);
    expect((await put([message(String(meta.documentId), { pageNumber: 4 })])).status).toBe(400);

    const state = await (await server.app.request('/api/learning/state')).json() as { sessions: Array<{ id: string }> };
    expect(state.sessions.map(session => session.id)).toEqual([meta.id]);
    const body = await opened(String(meta.id));
    expect(body.messages).toEqual([
      { ...question, quotes: [quote] },
      { ...answer, content: '回答进行中', status: 'stopped' },
    ]);
  });

  it('saves the reading position within the courseware and rejects foreign documents or pages out of range', async () => {
    const { meta } = await upload();
    const put = (body: unknown) => server.app.request(`/api/learning/sessions/${meta.id}/position`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await put({ documentId: meta.documentId, currentPage: 3 })).status).toBe(200);
    expect((await put({ documentId: meta.documentId, currentPage: 4 })).status).toBe(400);
    expect((await put({ documentId: randomUUID(), currentPage: 2 })).status).toBe(409);
    expect((await opened(String(meta.id))).workspace.currentPage).toBe(3);
  });

  it('renames sessions within 1–80 characters and stores partial layout preferences', async () => {
    const { meta } = await upload();
    const rename = (title: unknown) => server.app.request(`/api/learning/sessions/${meta.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }),
    });
    expect((await rename('x'.repeat(81))).status).toBe(400);
    expect((await (await rename('  信号学习 ')).json() as { session: unknown }).session).toMatchObject({ title: '信号学习', customTitle: true });

    const settings = (body: unknown) => server.app.request('/api/learning/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await settings({ chatPanel: { collapsed: true, width: 512.4 } })).status).toBe(200);
    expect((await settings({ sidebarPinned: false })).status).toBe(200);
    expect((await settings({ chatPanel: { width: 'wide' } })).status).toBe(400);
    expect((await settings({})).status).toBe(400);
    const state = await (await server.app.request('/api/learning/state')).json() as { settings: unknown };
    expect(state.settings).toEqual({
      sidebarPinned: false, explanationPanel: null, chatPanel: { collapsed: true, width: 512 }, translation: null,
    });
  });

  it('searches session names, courseware names and message text literally', async () => {
    const { meta: signals } = await upload({ title: '信号学习', fileName: 'signals.pdf' });
    const { meta: other } = await upload({ title: '其他', fileName: 'other.pdf' });
    const put = (sessionId: string, messages: unknown[]) => server.app.request(`/api/learning/sessions/${sessionId}/messages`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
    });
    await put(String(other.id), [
      message(String(other.documentId), { content: '傅里叶变换把信号分解为 100% 的正弦分量' }),
      message(String(other.documentId), { sequence: 1, kind: 'explain', content: '讲解' }),
    ]);
    const search = async (q: string) => (await (await server.app.request(`/api/learning/sessions/search?q=${encodeURIComponent(q)}`)).json() as { rows: Array<Record<string, unknown>> }).rows;
    expect((await search('信号')).map(row => [row['id'], row['matchKind']])).toEqual([[other.id, 'message'], [signals.id, 'title']]);
    expect(await search('SIGNALS')).toMatchObject([{ id: signals.id, matchKind: 'file', snippet: 'signals.pdf' }]);
    expect(await search('100%')).toMatchObject([{ id: other.id, matchKind: 'message', snippet: '傅里叶变换把信号分解为 100% 的正弦分量', messageCount: 1 }]);
    expect(await search('0%的')).toEqual([]);
    expect(await search('')).toHaveLength(2);
  });

  it('round-trips reasoning text on UI messages', async () => {
    const { meta } = await upload();
    const question = message(String(meta.documentId), { reasoning: '先看定义，再套公式。' });
    const answer = message(String(meta.documentId), {
      role: 'assistant', sequence: 1, content: '因为推导成立。', reasoning: '检查边界条件。',
    });
    const put = (messages: unknown[]) => server.app.request(`/api/learning/sessions/${meta.id}/messages`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
    });
    expect((await put([question, answer])).status).toBe(200);
    const body = await opened(String(meta.id));
    expect(body.messages).toEqual([
      { ...question, reasoning: '先看定义，再套公式。' },
      { ...answer, reasoning: '检查边界条件。' },
    ]);

    // 未提供 reasoning 的消息不返回该字段。
    const plain = message(String(meta.documentId), { sequence: 2 });
    expect((await put([plain])).status).toBe(200);
    expect((await opened(String(meta.id))).messages.at(-1)).not.toHaveProperty('reasoning');
  });

  it('deleting a session removes its courseware, messages and model context', async () => {
    const { meta: kept } = await upload();
    const { meta: removed } = await upload();
    for (const meta of [kept, removed]) {
      appendChatMessage(server.db, { sessionId: String(meta.id), role: 'user', text: '问题' });
    }
    const response = await server.app.request(`/api/learning/sessions/${removed.id}`, { method: 'DELETE' });
    expect(response.status).toBe(200);
    const count = (sql: string) => Number(server.db.get<{ count: number }>(sql)?.count ?? 0);
    expect(count('SELECT count(*) AS count FROM sessions')).toBe(1);
    expect(count('SELECT count(*) AS count FROM messages')).toBe(0);
    expect(count('SELECT count(*) AS count FROM chat_messages')).toBe(1);
    expect(existsSync(documentFile(server.dataDir, String(removed.id)))).toBe(false);
    expect(existsSync(documentFile(server.dataDir, String(kept.id)))).toBe(true);
  });
});
