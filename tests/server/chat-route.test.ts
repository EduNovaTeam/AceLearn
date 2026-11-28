// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMessageContent } from '@/server/chat/store';
import { createSession, newSessionInput } from '@/server/learning/store';
import { createTestServer, DONE, chunk, pdfBytes, startModelStub, textChunk, toolCallChunk, writeSse, type ModelStub, type TestServer } from './helpers';

const image = 'data:image/png;base64,iVBORw0KGgo=';
let server: TestServer;
let stub: ModelStub | undefined;
let sessionId: string;
let documentId: string;

beforeEach(() => {
  server = createTestServer();
  sessionId = randomUUID();
  documentId = randomUUID();
  createSession(server.db, server.dataDir, newSessionInput({
    id: sessionId, documentId, title: '课件', fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 3,
  }), pdfBytes());
});
afterEach(async () => {
  await stub?.close();
  stub = undefined;
  server.cleanup();
});

function payload(overrides: Record<string, unknown> = {}) {
  return {
    sessionId, sessionTitle: '课件', documentId, requestId: 'req', pageNumber: 2, totalPages: 3,
    kind: 'question', input: '本页是什么？', currentPage: { pageNumber: 2, text: '内容', image },
    nearbyPages: [{ pageNumber: 1, text: '第一页' }, { pageNumber: 3, text: '第三页' }], history: [],
    ...overrides,
  };
}

async function configure(url: string, capabilities: Record<string, boolean> = {}) {
  server.settings.patch({
    model: { baseUrl: url, apiKey: 'test-key', model: 'test-model' },
    capabilities: { imageInput: true, toolCalls: true, contextCompaction: true, ...capabilities },
  });
}

function chat(body: unknown, init: RequestInit = {}) {
  return server.app.request('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'accept-language': 'zh-CN', ...(init.headers as Record<string, string> | undefined) },
    body: JSON.stringify(body),
    ...init,
  });
}

function chatMessages() {
  return server.db.all<{ role: string; content: string; status: string }>(
    'SELECT role, content, status FROM chat_messages WHERE session_id = ? ORDER BY id',
    [sessionId],
  ).map(row => ({ role: row.role, status: row.status, ...parseMessageContent(row.content) }));
}

interface UpstreamBody {
  model?: unknown;
  max_tokens?: unknown;
  stream?: unknown;
  stream_options?: unknown;
  reasoning_effort?: unknown;
  thinking?: unknown;
  messages?: Array<{ role?: unknown; content: unknown }>;
  tools?: Array<{ function: { name: string } }>;
}

function requestBody(index: number): UpstreamBody {
  const request = stub?.requests[index];
  if (!request) throw new Error(`缺少第 ${index} 次上游请求`);
  return request.body as UpstreamBody;
}

describe('POST /api/chat', () => {
  it('rejects invalid requests before calling a model', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [DONE]));
    await configure(stub.url);
    const response = await chat(payload({ pageNumber: 4 }));
    expect(response.status).toBe(400);
    expect(stub.requests).toHaveLength(0);
  });

  it('fails with 409 when no model is configured', async () => {
    const response = await chat(payload());
    expect(response.status).toBe(409);
    expect((await response.json() as { error: string }).error).toBe('尚未配置模型，请在「设置 → 模型」中填写接口地址、API Key 和模型。');
  });

  it('explains with one direct request, sends the ±5 pages and persists the turn', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [
      textChunk('讲解'), textChunk('正文'), chunk({}, 'stop'), DONE,
    ]));
    await configure(stub.url);
    const response = await chat(payload({ kind: 'explain', input: '讲解本页' }));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('正文');
    expect(stub.requests).toHaveLength(1);
    const body = requestBody(0);
    expect(body).toMatchObject({ model: 'test-model', max_tokens: 16384, stream: true, stream_options: { include_usage: true } });
    const messages = body.messages ?? [];
    const parts = messages.flatMap(message => typeof message.content === 'string' ? [] : message.content as Array<{ type: string; text?: string; image_url?: { url: string } }>);
    expect(parts.filter(part => part.type === 'image_url').map(part => part.image_url?.url)).toEqual([image]);
    const lastText = parts.filter(part => part.type === 'text').at(-1)?.text ?? '';
    expect(lastText).toContain('第一页');
    expect(lastText).toContain('第三页');
    await vi.waitFor(() => expect(chatMessages()).toEqual([
      { role: 'user', status: 'done', text: '讲解本页', kind: 'explain', page: 2, requestId: 'req' },
      { role: 'assistant', status: 'done', text: '讲解正文', kind: 'explain', page: 2, requestId: 'req' },
    ]));
  });

  it('answers questions through at most two model requests and the second request offers no tools', async () => {
    stub = await startModelStub((_body, index, res) => {
      if (index === 0) {
        writeSse(res, [toolCallChunk('read_pages', { pages: [1, 3] }), chunk({}, 'tool_calls'), DONE]);
        return;
      }
      writeSse(res, [textChunk('答案'), chunk({}, 'stop'), DONE]);
    });
    await configure(stub.url);
    const response = await chat(payload());
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('答案');
    expect(stub.requests).toHaveLength(2);

    const first = requestBody(0);
    expect((first.tools ?? []).map(tool => tool.function.name)).toEqual(['read_pages']);
    expect(JSON.stringify(first.messages)).toContain('本页是什么？');

    const second = requestBody(1);
    expect(second.tools).toBeUndefined();
    const toolMessages = (second.messages ?? []).filter(message => message.role === 'tool');
    expect(toolMessages).toHaveLength(1);
    expect(JSON.stringify(toolMessages[0].content)).toContain('第一页');
    expect(JSON.stringify(toolMessages[0].content)).toContain('第三页');
    expect(JSON.stringify(toolMessages[0].content)).not.toContain('本页是什么？');

    await vi.waitFor(() => expect(chatMessages()).toEqual([
      { role: 'user', status: 'done', text: '本页是什么？', kind: 'question', page: 2, requestId: 'req' },
      { role: 'assistant', status: 'done', text: '答案', kind: 'question', page: 2, requestId: 'req' },
    ]));
  });

  it('inlines nearby page text and sends no tools when tool calls are disabled', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('直接回答'), chunk({}, 'stop'), DONE]));
    await configure(stub.url, { toolCalls: false });
    const response = await chat(payload());
    expect(await response.text()).toContain('直接回答');
    expect(stub.requests).toHaveLength(1);
    const body = requestBody(0);
    expect(body.tools).toBeUndefined();
    const lastText = (body.messages ?? []).flatMap(message => typeof message.content === 'string' ? [] : message.content as Array<{ type: string; text?: string }>)
      .filter(part => part.type === 'text').at(-1)?.text ?? '';
    expect(lastText).toContain('【课件材料：第 1 页】');
    expect(lastText).toContain('第一页');
    expect(lastText).toContain('第三页');
  });

  it('sends no image parts when image input is disabled', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('文字回答'), chunk({}, 'stop'), DONE]));
    await configure(stub.url, { imageInput: false });
    const response = await chat(payload({ kind: 'explain', input: '讲解本页' }));
    expect(await response.text()).toContain('文字回答');
    const parts = (requestBody(0).messages ?? []).flatMap(message => typeof message.content === 'string' ? [] : message.content as Array<{ type: string }>);
    expect(parts.some(part => part.type === 'image_url')).toBe(false);
  });

  it('applies reasoning effort and the DeepSeek thinking switch from settings', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('好的'), chunk({}, 'stop'), DONE]));
    server.settings.patch({ model: { baseUrl: stub.url, apiKey: 'test-key', model: 'deepseek-chat', reasoningEffort: 'high' } });
    expect(await (await chat(payload({ kind: 'explain', input: '讲解本页' }))).text()).toContain('好的');
    expect(requestBody(0).reasoning_effort).toBe('high');
    expect(requestBody(0).thinking).toEqual({ type: 'enabled' });

    server.settings.patch({ model: { reasoningEffort: 'none' } });
    expect(await (await chat(payload({ kind: 'explain', input: '再讲一次' }))).text()).toContain('好的');
    expect(requestBody(1).reasoning_effort).toBeUndefined();
    expect(requestBody(1).thinking).toEqual({ type: 'disabled' });
  });

  it('aborts the upstream request when the client disconnects and marks the answer stopped', async () => {
    let upstreamClosed = false;
    stub = await startModelStub((_body, _index, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(textChunk('部分回答'));
      res.req.once('aborted', () => { upstreamClosed = true; });
      res.req.once('close', () => { if (!res.writableEnded) upstreamClosed = true; });
      res.once('close', () => { upstreamClosed = true; });
    });
    await configure(stub.url);
    const abort = new AbortController();
    const response = await chat(payload({ kind: 'explain', input: '讲解本页' }), { signal: abort.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes('text-delta')) {
      const { done, value } = await reader.read();
      if (done) break;
      received += decoder.decode(value, { stream: true });
    }
    expect(received).toContain('部分回答');
    abort.abort();
    await reader.cancel().catch(() => undefined);
    await vi.waitFor(() => expect(chatMessages().at(-1)).toMatchObject({ role: 'assistant', status: 'stopped' }));
    await vi.waitFor(() => expect(upstreamClosed).toBe(true));
  });
});
