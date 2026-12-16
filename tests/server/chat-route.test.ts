// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_CONTEXT_COMPACTION_SYSTEM } from '@/server/chat/prompts';
import { DEFAULT_MODEL, type ModelConfig } from '@/lib/settings';
import { parseMessageContent } from '@/server/chat/store';
import { saveAttachment } from '@/server/learning/attachments';
import { createConversation, createSession, newSessionInput } from '@/server/learning/store';
import { saveMemoryChunk, upsertProfileFact } from '@/server/memory/repository';
import { createTestServer, DONE, chunk, pdfBytes, startModelStub, textChunk, toolCallChunk, writeSse, type ModelStub, type TestServer } from './helpers';

const image = 'data:image/png;base64,iVBORw0KGgo=';
const SCREENSHOT = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const screenshotUrl = `data:image/png;base64,${Buffer.from(SCREENSHOT).toString('base64')}`;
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
  }), { content: pdfBytes() });
});
afterEach(async () => {
  await stub?.close();
  stub = undefined;
  server.cleanup();
});

function payload(overrides: Record<string, unknown> = {}) {
  return {
    sessionId, conversationId: sessionId, sessionTitle: '课件', documentId, requestId: 'req', pageNumber: 2, totalPages: 3,
    kind: 'question', input: '本页是什么？', currentPage: { pageNumber: 2, text: '内容', image },
    nearbyPages: [{ pageNumber: 1, text: '第一页' }, { pageNumber: 3, text: '第三页' }], history: [],
    ...overrides,
  };
}

function modelRow(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return { ...DEFAULT_MODEL, ...overrides };
}

async function configure(url: string, rowOverrides: Partial<ModelConfig> = {}) {
  server.settings.patch({
    models: [modelRow({ baseUrl: url, apiKey: 'test-key', model: 'test-model', ...rowOverrides })],
    capabilities: { memory: false, personalization: false },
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

type Part = { type: string; text?: string; image_url?: { url: string } };

/** Content parts of the last user message of an upstream request. */
function lastUserParts(body: UpstreamBody): Part[] {
  const message = [...(body.messages ?? [])].reverse().find(item => item.role === 'user');
  return typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : (message?.content ?? []) as Part[];
}

const imagesOf = (parts: Part[]) => parts.filter(part => part.type === 'image_url').map(part => part.image_url?.url);
const textOf = (parts: Part[]) => parts.filter(part => part.type === 'text').map(part => part.text).join('\n');

interface EmittedBudget { type: string; id?: string; data: { usedTokens: number; contextWindow: number; estimated: boolean } }

/** Context-budget data parts of the UI message stream, in arrival order. */
function emittedBudgets(streamed: string): EmittedBudget[] {
  return streamed.split('\n\n')
    .map(block => block.trim().replace(/^data:\s*/, ''))
    .filter(line => line.startsWith('{') && line.includes('"data-context-budget"'))
    .map(line => JSON.parse(line) as EmittedBudget);
}

/** Provider usage on the final chunk of one upstream request. */
function usageChunk(promptTokens: number, completionTokens: number): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
  })}\n\n`;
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

  it('answers inside the conversation it was asked in: other conversations\' questions stay out, explanations are shared', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('好的'), chunk({}, 'stop'), DONE]));
    await configure(stub.url, { toolCalls: false });
    const settled = () => vi.waitFor(() => expect(chatMessages().at(-1)).toMatchObject({ role: 'assistant', status: 'done' }));
    expect(await (await chat(payload({ kind: 'explain', input: '讲解本页', requestId: 'explain' }))).text()).toContain('好的');
    await settled();
    expect(await (await chat(payload({ input: '第一个对话的问题', requestId: 'first' }))).text()).toContain('好的');
    await settled();
    const second = createConversation(server.db, sessionId, randomUUID()).id;
    expect(await (await chat(payload({ conversationId: second, input: '第二个对话的问题', requestId: 'second' }))).text()).toContain('好的');

    const context = JSON.stringify(requestBody(2).messages);
    expect(context).toContain('讲解本页');
    expect(context).toContain('第二个对话的问题');
    expect(context).not.toContain('第一个对话的问题');
    const rows = server.db.all<{ conversation_id: string | null; content: string }>(
      'SELECT conversation_id, content FROM chat_messages WHERE session_id = ? ORDER BY id', [sessionId],
    ).map(row => [row.conversation_id, parseMessageContent(row.content).requestId]);
    expect(rows).toEqual([[null, 'explain'], [null, 'explain'], [sessionId, 'first'], [sessionId, 'first'], [second, 'second'], [second, 'second']]);

    const missing = await chat(payload({ conversationId: randomUUID() }));
    expect(missing.status).toBe(404);
    expect((await missing.json() as { error: string }).error).toBe('对话不存在或已被关闭。');
  });

  it('explains with one direct request without streaming its reasoning, sends the ±5 pages and persists the turn', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [
      chunk({ reasoning_content: '讲解思考' }), textChunk('讲解'), textChunk('正文'), chunk({}, 'stop'), DONE,
    ]));
    await configure(stub.url);
    const response = await chat(payload({ kind: 'explain', input: '讲解本页' }));
    expect(response.status).toBe(200);
    const streamed = await response.text();
    expect(streamed).toContain('正文');
    expect(streamed).not.toContain('"type":"reasoning-delta"');
    expect(streamed).not.toContain('讲解思考');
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

  it('compacts the history and continues the answer once the output budget cuts it off', async () => {
    stub = await startModelStub((_body, index, res) => {
      if (index === 0) writeSse(res, [textChunk('前半段。'), chunk({}, 'length'), DONE]);
      else if (index === 1) writeSse(res, [textChunk('压缩后的检查点'), chunk({}, 'stop'), DONE]);
      else writeSse(res, [textChunk('后半段。'), chunk({}, 'stop'), DONE]);
    });
    await configure(stub.url);
    const history = [1, 2, 3, 4].flatMap(round => ['user', 'assistant'].map((role, offset) => ({
      id: `h${round}${role}`, documentId, sequence: (round - 1) * 2 + offset, role,
      pageNumber: 1, kind: 'question', content: role === 'user' ? `问题 ${round}` : `回答 ${round}`,
      status: 'completed', requestId: `turn-${round}`,
    })));
    const response = await chat(payload({ kind: 'explain', input: '讲解本页', history }));
    expect(response.status).toBe(200);

    // 截断 → 先压缩历史（第二个请求是压缩模型），再用压缩后的历史续写（第三个请求）。
    await vi.waitFor(() => expect(stub?.requests).toHaveLength(3));
    expect(JSON.stringify(requestBody(1).messages)).toContain(CHAT_CONTEXT_COMPACTION_SYSTEM);
    const continuation = requestBody(2);
    const messages = continuation.messages ?? [];
    expect(messages.at(-1)).toMatchObject({
      role: 'user', content: '请紧接上文继续写，从被打断的地方接着写；不要重复已经写过的内容，也不要重新开头。',
    });
    expect(messages.at(-2)).toMatchObject({ role: 'assistant', content: '前半段。' });
    expect(JSON.stringify(messages)).toContain('压缩后的检查点');
    expect(JSON.stringify(messages)).not.toContain('问题 1');

    const streamed = await response.text();
    expect(streamed).toContain('前半段。');
    expect(streamed).toContain('后半段。');
    expect(streamed.match(/"type":"start"/g)).toHaveLength(1);
    expect(streamed.match(/"type":"finish"/g)).toHaveLength(1);
    expect(streamed).not.toContain('"finishReason":"length"');
    await vi.waitFor(() => expect(chatMessages().at(-1)).toMatchObject({
      role: 'assistant', status: 'done', text: '前半段。后半段。',
    }));
  });

  it('keeps the partial answer when the compactor itself is truncated', async () => {
    stub = await startModelStub((_body, index, res) => {
      writeSse(res, [textChunk(index === 0 ? '先保留这段' : '压缩并未完成'), chunk({}, 'length'), DONE]);
    });
    await configure(stub.url, { toolCalls: false });
    const history = [1, 2, 3, 4].flatMap(round => ['user', 'assistant'].map((role, offset) => ({
      id: `h${round}${role}`, documentId, sequence: (round - 1) * 2 + offset, role,
      pageNumber: 1, kind: 'question', content: `第${round}轮`, status: 'completed', requestId: `turn-${round}`,
    })));
    const streamed = await (await chat(payload({ history }))).text();
    expect(stub.requests).toHaveLength(2);
    expect(JSON.stringify(requestBody(1).messages)).toContain(CHAT_CONTEXT_COMPACTION_SYSTEM);
    expect(streamed).toContain('"finishReason":"length"');
    expect(streamed).not.toContain('压缩并未完成');
    expect(chatMessages().at(-1)).toMatchObject({ text: '先保留这段', status: 'stopped' });
    expect(server.db.get('SELECT 1 FROM context_checkpoints WHERE covered_through_message_id IS NOT NULL')).toBeUndefined();
  });

  it('stops after the continuation budget when every attempt is cut off again', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('又一段。'), chunk({}, 'length'), DONE]));
    await configure(stub.url);
    const response = await chat(payload({ kind: 'question', input: '本页是什么？' }));
    const streamed = await response.text();
    expect(streamed.match(/"type":"finish"/g)).toHaveLength(1);
    expect(streamed).toContain('"finishReason":"length"');
    // 首次请求 + 默认两次续写后放弃：正文保留，状态按截断记为 stopped。
    expect(stub.requests).toHaveLength(3);
    await vi.waitFor(() => expect(chatMessages().at(-1)).toMatchObject({ role: 'assistant', status: 'stopped', text: '又一段。又一段。又一段。' }));
  });

  it('does not send a continuation that no longer fits after adding the partial answer', async () => {
    const long = '段'.repeat(2500);
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk(long), chunk({}, 'length'), DONE]));
    await configure(stub.url, { contextWindowTokens: 8192, imageInput: false, toolCalls: false });
    const streamed = await (await chat(payload({ nearbyPages: [] }))).text();
    expect(streamed).toContain('"finishReason":"length"');
    expect(stub.requests).toHaveLength(1);
    expect(chatMessages().at(-1)).toMatchObject({ status: 'stopped', text: long });
  });

  it.each([{ prompt_tokens: 100 }, { completion_tokens: 12 }])('labels partial OpenAI-compatible usage as estimated: %o', async usage => {
    const partial = `data: ${JSON.stringify({ id: 'usage', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [], usage })}\n\n`;
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('保留正文'), chunk({}, 'stop'), partial, DONE]));
    await configure(stub.url, { model: 'Qwen/Qwen2.5-7B-Instruct' });
    const streamed = await (await chat(payload())).text();
    const measured = emittedBudgets(streamed).at(-1)!.data;
    expect(measured.estimated).toBe(true);
    expect(measured.usedTokens).toBeGreaterThan(usage.prompt_tokens ?? usage.completion_tokens!);
    expect(requestBody(0).model).toBe('Qwen/Qwen2.5-7B-Instruct');
  });

  it('stops an upstream compaction without committing a checkpoint or dispatching an answer', async () => {
    const arrived = Promise.withResolvers<void>();
    let disconnected = false;
    stub = await startModelStub((_body, _index, res) => {
      res.on('close', () => { disconnected = true; });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(textChunk('not a complete summary'));
      arrived.resolve();
    });
    await configure(stub.url, { imageInput: false });
    const history = [1, 2, 3, 4, 5].flatMap(round => ['user', 'assistant'].map((role, offset) => ({
      id: `h${round}${role}`, documentId, sequence: (round - 1) * 2 + offset, role,
      pageNumber: 1, kind: 'question', content: '知识'.repeat(450), status: 'completed', requestId: `r-${round}`,
    })));
    const abort = new AbortController();
    const response = chat(payload({ history }), { signal: abort.signal });
    await arrived.promise;
    abort.abort();
    expect((await response).status).toBe(503);
    await vi.waitFor(() => expect(disconnected).toBe(true));
    expect(JSON.stringify(requestBody(0).messages)).toContain(CHAT_CONTEXT_COMPACTION_SYSTEM);
    expect(stub.requests).toHaveLength(1);
    expect(chatMessages().at(-1)).toMatchObject({ status: 'stopped' });
    expect(server.db.get('SELECT checkpoint_text FROM context_checkpoints WHERE covered_through_message_id IS NOT NULL')).toBeUndefined();
  });

  it('streams a context budget estimated from the prepared prompt when the provider reports no usage', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('好的'), chunk({}, 'stop'), DONE]));
    await configure(stub.url);
    const streamed = await (await chat(payload({ kind: 'explain', input: '讲解本页' }))).text();
    const budgets = emittedBudgets(streamed);
    // 先发提示词初值，再在一步完成后加上输出估算：同一估计器，值只增不减。
    expect(budgets.length).toBeGreaterThanOrEqual(2);
    expect(budgets[0]).toMatchObject({ type: 'data-context-budget', id: 'context-budget' });
    for (const part of budgets) {
      expect(part).toMatchObject({ type: 'data-context-budget', id: 'context-budget' });
      expect(part.data).toMatchObject({ contextWindow: DEFAULT_MODEL.contextWindowTokens, estimated: true });
      expect(Number.isInteger(part.data.usedTokens)).toBe(true);
      expect(part.data.usedTokens).toBeGreaterThan(0);
    }
    expect(budgets.at(-1)!.data.usedTokens).toBeGreaterThan(budgets[0]!.data.usedTokens);
  });

  it('estimates the second tool step from the actual pages returned, not the initial preparation', async () => {
    stub = await startModelStub((_body, index, res) => {
      if (index % 2 === 0) {
        writeSse(res, [toolCallChunk('read_pages', { pages: [1] }), chunk({}, 'tool_calls'), DONE]);
        return;
      }
      writeSse(res, [textChunk('答案正文'), chunk({}, 'stop'), DONE]);
    });
    await configure(stub.url);
    // The last system message is shorter and the tool schema is gone. Vary only returned material.
    const costs: number[] = [];
    for (const text of ['页', '页'.repeat(1001)]) {
      const conversationId = createConversation(server.db, sessionId, randomUUID()).id;
      const streamed = await (await chat(payload({ conversationId, nearbyPages: [{ pageNumber: 1, text }] }))).text();
      const budgets = emittedBudgets(streamed).map(part => part.data);
      expect(budgets.every(item => item.estimated === true)).toBe(true);
      costs.push(budgets.at(-1)!.usedTokens);
    }
    expect(stub.requests).toHaveLength(4);
    expect(costs[1] - costs[0]).toBe(1000);
  });

  it('reports the last model request, not the sum, across tool steps', async () => {
    stub = await startModelStub((_body, index, res) => {
      if (index === 0) {
        writeSse(res, [toolCallChunk('read_pages', { pages: [1] }), chunk({}, 'tool_calls'), usageChunk(100, 10), DONE]);
        return;
      }
      writeSse(res, [textChunk('答案'), chunk({}, 'stop'), usageChunk(250, 20), DONE]);
    });
    await configure(stub.url);
    const streamed = await (await chat(payload())).text();
    const budgets = emittedBudgets(streamed).map(part => part.data);
    expect(budgets.some(item => item.usedTokens === 110 && item.estimated === false)).toBe(true);
    expect(budgets.at(-1)).toEqual({ usedTokens: 270, contextWindow: DEFAULT_MODEL.contextWindowTokens, estimated: false });
    expect(budgets.some(item => item.usedTokens === 380)).toBe(false);
    expect(budgets.every(item => Number.isInteger(item.usedTokens) && item.usedTokens > 0)).toBe(true);
    const sample = server.db.get('SELECT last_prompt_reported_tokens, last_prompt_estimated_tokens FROM context_checkpoints WHERE conversation_id = ?', [sessionId]);
    expect(sample?.last_prompt_reported_tokens).toBe(250);
    expect(Number(sample?.last_prompt_estimated_tokens)).toBeGreaterThan(8192);
    expect(stub.requests).toHaveLength(2);
  });

  it('re-anchors the context budget to the continuation prompt instead of summing requests', async () => {
    stub = await startModelStub((_body, index, res) => {
      if (index === 0) writeSse(res, [textChunk('前半段。'), chunk({}, 'length'), usageChunk(500, 50), DONE]);
      else if (index === 1) writeSse(res, [textChunk('压缩后的检查点'), chunk({}, 'stop'), DONE]);
      else writeSse(res, [textChunk('后半段。'), chunk({}, 'stop'), usageChunk(300, 40), DONE]);
    });
    await configure(stub.url);
    const history = [1, 2, 3, 4].flatMap(round => ['user', 'assistant'].map((role, offset) => ({
      id: `h${round}${role}`, documentId, sequence: (round - 1) * 2 + offset, role,
      pageNumber: 1, kind: 'question', content: role === 'user' ? `问题 ${round}` : `回答 ${round}`,
      status: 'completed', requestId: `turn-${round}`,
    })));
    const streamed = await (await chat(payload({ kind: 'explain', input: '讲解本页', history }))).text();
    await vi.waitFor(() => expect(stub?.requests).toHaveLength(3));
    const budgets = emittedBudgets(streamed).map(part => part.data);
    expect(budgets.some(item => item.usedTokens === 550)).toBe(true);
    expect(budgets.at(-1)).toEqual({ usedTokens: 340, contextWindow: DEFAULT_MODEL.contextWindowTokens, estimated: false });
    expect(budgets.some(item => item.usedTokens === 890)).toBe(false);
    expect(server.db.get('SELECT last_prompt_reported_tokens FROM context_checkpoints WHERE conversation_id = ?', [sessionId]))
      .toEqual({ last_prompt_reported_tokens: 300 });
  });

  it('keeps the last known context budget when the client stops the answer', async () => {
    stub = await startModelStub((_body, _index, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(textChunk('部分回答'));
    });
    await configure(stub.url);
    const abort = new AbortController();
    const response = await chat(payload({ kind: 'explain', input: '讲解本页' }), { signal: abort.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes('data-context-budget')) {
      const { done, value } = await reader.read();
      if (done) break;
      received += decoder.decode(value, { stream: true });
    }
    const budgets = emittedBudgets(received);
    expect(budgets.length).toBeGreaterThan(0);
    expect(budgets.at(-1)!.data.estimated).toBe(true);
    expect(budgets.at(-1)!.data.usedTokens).toBeGreaterThan(0);
    abort.abort();
    await reader.cancel().catch(() => undefined);
    await vi.waitFor(() => expect(chatMessages().at(-1)).toMatchObject({ role: 'assistant', status: 'stopped' }));
  });

  it('counts reasoning returned with a tool call when the next request has no usage', async () => {
    const thoughts = ['想', '想'.repeat(1001)];
    stub = await startModelStub((_body, index, res) => {
      if (index % 2 === 0) writeSse(res, [chunk({ reasoning_content: thoughts[index / 2] }),
        toolCallChunk('read_pages', { pages: [1] }), chunk({}, 'tool_calls'), DONE]);
      else writeSse(res, [textChunk('答案'), chunk({}, 'stop'), DONE]);
    });
    await configure(stub.url);
    const costs: number[] = [];
    for (const [index, thought] of thoughts.entries()) {
      const conversationId = createConversation(server.db, sessionId, randomUUID()).id;
      const streamed = await (await chat(payload({ conversationId }))).text();
      expect(requestBody(index * 2 + 1).messages).toContainEqual(expect.objectContaining({ reasoning_content: thought }));
      const last = emittedBudgets(streamed).at(-1)!.data;
      expect(last.estimated).toBe(true);
      costs.push(last.usedTokens);
    }
    expect(costs[1] - costs[0]).toBe(1000);
  });

  it('continues a mixed text and tool step twice without repeating the pre-tool text or charging it twice', async () => {
    const intro = '先'.repeat(1024);
    stub = await startModelStub((_body, index, res) => {
      if (index === 0) writeSse(res, [textChunk(intro), toolCallChunk('read_pages', { pages: [1] }), chunk({}, 'tool_calls'), DONE]);
      else writeSse(res, [textChunk(`回答${index}`), chunk({}, index === 3 ? 'stop' : 'length'), DONE]);
    });
    await configure(stub.url, { imageInput: false, contextWindowTokens: 8192 });
    const streamed = await (await chat(payload())).text();
    expect(streamed).toContain('回答3');
    expect(stub.requests).toHaveLength(4);
    for (const index of [2, 3]) {
      const messages = requestBody(index).messages!;
      expect(JSON.stringify(messages).split(intro)).toHaveLength(2);
      expect(messages.filter(message => message.role === 'tool')).toHaveLength(1);
      expect(messages.at(-2)).toMatchObject({ role: 'assistant', content: index === 2 ? '回答1' : '回答1回答2' });
    }
    expect(chatMessages().at(-1)).toMatchObject({ status: 'done', text: `${intro}回答1回答2回答3` });
  });

  it.each(['zh', 'en'])('keeps results but not tool instructions in the final round and both continuations (%s)', async language => {
    stub = await startModelStub((_body, index, res) => {
      if (index === 0) writeSse(res, [toolCallChunk('read_pages', { pages: [1] }), chunk({}, 'tool_calls'), DONE]);
      else writeSse(res, [textChunk(`段${index}`), chunk({}, index === 3 ? 'stop' : 'length'), DONE]);
    });
    await configure(stub.url);
    server.settings.patch({ capabilities: { memory: true, personalization: true } });
    const streamed = await (await chat(payload(), { headers: { 'content-type': 'application/json', 'accept-language': language } })).text();
    expect(streamed).toContain('段3');
    expect(stub.requests).toHaveLength(4);
    const rules = (index: number) => requestBody(index).messages?.find(message => message.role === 'system')?.content;
    expect(rules(0)).toContain('memory_save');
    for (const index of [1, 2, 3]) {
      expect(requestBody(index).tools).toBeUndefined();
      expect(rules(index)).not.toMatch(/memory_|profile_|read_pages|web_search/);
      expect(rules(index)).toContain(language === 'zh' ? '使用中文回答' : 'Answer in English');
      const results = requestBody(index).messages?.filter(message => message.role === 'tool');
      expect(results).toHaveLength(1);
      expect(JSON.stringify(results)).toContain('第一页');
    }
    expect(requestBody(3).messages?.at(-2)).toMatchObject({ role: 'assistant', content: '段1段2' });
  });

  it('defaults to two model rounds and offers no tools in the last one', async () => {
    stub = await startModelStub((_body, index, res) => {
      if (index === 0) {
        writeSse(res, [
          chunk({ reasoning_content: '第一步思考' }), toolCallChunk('read_pages', { pages: [1, 3] }),
          chunk({}, 'tool_calls'), DONE,
        ]);
        return;
      }
      writeSse(res, [chunk({ reasoning_content: '第二步思考' }), textChunk('答案'), chunk({}, 'stop'), DONE]);
    });
    await configure(stub.url);
    const response = await chat(payload());
    expect(response.status).toBe(200);
    const streamed = await response.text();
    expect(streamed).toContain('答案');
    expect(streamed.match(/"type":"reasoning-delta"/g)).toHaveLength(2);
    expect(streamed).toContain('第一步思考');
    expect(streamed).toContain('第二步思考');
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

  it.each([3, 10])('offers tools through the penultimate round and answers by round %i', async maxAgentRounds => {
    stub = await startModelStub((body, index, res) => {
      if (body.tools && index < maxAgentRounds) {
        writeSse(res, [toolCallChunk('read_pages', { pages: [index === 0 ? 1 : 3] }, 0, `page_${index}`), chunk({}, 'tool_calls'), DONE]);
      } else {
        writeSse(res, [textChunk('结合两页作答'), chunk({}, 'stop'), DONE]);
      }
    });
    await configure(stub.url);
    server.settings.patch({ chat: { maxAgentRounds } });
    expect(await (await chat(payload())).text()).toContain('结合两页作答');
    expect(stub.requests).toHaveLength(maxAgentRounds);
    for (let i = 0; i < maxAgentRounds - 1; i++) {
      expect(requestBody(i).tools?.map(tool => tool.function.name)).toEqual(['read_pages']);
    }
    const last = requestBody(maxAgentRounds - 1);
    expect(last.tools).toBeUndefined();
    const results = last.messages?.filter(message => message.role === 'tool');
    expect(JSON.stringify(results)).toContain('第一页');
    expect(JSON.stringify(results)).toContain('第三页');
  });

  it('applies the next question’s limit without restarting and stops early when no tool is needed', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('直接作答'), chunk({}, 'stop'), DONE]));
    await configure(stub.url);
    server.settings.patch({ chat: { maxAgentRounds: 1 } });
    expect(await (await chat(payload())).text()).toContain('直接作答');
    expect(requestBody(0).tools).toBeUndefined();
    expect(JSON.stringify(requestBody(0).messages)).toContain('第一页');
    server.settings.patch({ chat: { maxAgentRounds: 5 } });
    expect(await (await chat(payload({ requestId: 'next-question' }))).text()).toContain('直接作答');
    expect(requestBody(1).tools?.map(tool => tool.function.name)).toEqual(['read_pages']);
    expect(stub.requests).toHaveLength(2);
  });

  it('limits read_pages to the courseware range from 「设置 → 对话」', async () => {
    stub = await startModelStub((_body, index, res) => {
      if (index === 0) {
        writeSse(res, [toolCallChunk('read_pages', { pages: [1, 3] }), chunk({}, 'tool_calls'), DONE]);
        return;
      }
      writeSse(res, [textChunk('答案'), chunk({}, 'stop'), DONE]);
    });
    await configure(stub.url);
    server.settings.patch({ chat: { pagesBefore: 0, pagesAfter: 1 } });
    expect(await (await chat(payload())).text()).toContain('答案');
    const tool = (requestBody(0).tools ?? [])[0] as { function: { name: string; description: string } };
    expect(tool.function.description).toContain('只能读取引用页之前最多 0 页、之后最多 1 页');
    const result = JSON.stringify((requestBody(1).messages ?? []).find(message => message.role === 'tool')?.content);
    expect(result).toContain('超出可读范围（引用页第 2 页之前 0 页、之后 1 页）');
    expect(result).not.toContain('第一页');
    expect(result).toContain('第三页');
  });

  it('uses the question row model id and inlines nearby pages when that row disables tools', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('直接回答'), chunk({}, 'stop'), DONE]));
    server.settings.patch({
      models: [
        modelRow({ baseUrl: stub.url, apiKey: 'test-key', model: 'main-model' }),
        modelRow({ id: 'fast', baseUrl: stub.url, apiKey: 'test-key', model: 'fast-model', toolCalls: false, imageInput: false }),
      ],
      features: { question: 'fast' },
    });
    const response = await chat(payload());
    expect(await response.text()).toContain('直接回答');
    expect(stub.requests).toHaveLength(1);
    const body = requestBody(0);
    expect(body.model).toBe('fast-model');
    expect(body.tools).toBeUndefined();
    const parts = (body.messages ?? []).flatMap(message => typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : message.content as Array<{ type: string; text?: string }>);
    expect(parts.some(part => part.type === 'image_url')).toBe(false);
    const lastText = parts.filter(part => part.type === 'text').at(-1)?.text ?? '';
    expect(lastText).toContain('【课件材料：第 1 页】');
    expect(lastText).toContain('第一页');
    expect(lastText).toContain('第三页');
  });

  it('uses the explain row model id and sends no images when that row disables image input', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('文字回答'), chunk({}, 'stop'), DONE]));
    server.settings.patch({
      models: [
        modelRow({ baseUrl: stub.url, apiKey: 'test-key', model: 'main-model' }),
        modelRow({ id: 'text-only', baseUrl: stub.url, apiKey: 'test-key', model: 'text-model', imageInput: false }),
      ],
      features: { explain: 'text-only' },
    });
    const response = await chat(payload({ kind: 'explain', input: '讲解本页' }));
    expect(await response.text()).toContain('文字回答');
    expect(requestBody(0).model).toBe('text-model');
    const parts = (requestBody(0).messages ?? []).flatMap(message => typeof message.content === 'string' ? [] : message.content as Array<{ type: string }>);
    expect(parts.some(part => part.type === 'image_url')).toBe(false);
  });

  it('explains a Markdown section from its text alone, without a page image', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('讲解'), chunk({}, 'stop'), DONE]));
    await configure(stub.url);
    const response = await chat(payload({ kind: 'explain', input: '讲解本页', currentPage: { pageNumber: 2, text: '## 小节\n正文' } }));
    expect(await response.text()).toContain('讲解');
    const parts = lastUserParts(requestBody(0));
    expect(imagesOf(parts)).toEqual([]);
    expect(textOf(parts)).toContain('【课件材料：第 2 页】\n## 小节\n正文');
    expect(textOf(parts)).not.toContain('【图片');
  });

  it('applies reasoning effort and the DeepSeek thinking switch from settings', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('好的'), chunk({}, 'stop'), DONE]));
    server.settings.patch({ models: [modelRow({ baseUrl: stub.url, apiKey: 'test-key', model: 'deepseek-chat', reasoningEffort: 'high' })] });
    expect(await (await chat(payload({ kind: 'explain', input: '讲解本页' }))).text()).toContain('好的');
    expect(requestBody(0).reasoning_effort).toBe('high');
    expect(requestBody(0).thinking).toEqual({ type: 'enabled' });

    server.settings.patch({ models: [modelRow({ baseUrl: stub.url, apiKey: 'test-key', model: 'deepseek-chat', reasoningEffort: 'none' })] });
    expect(await (await chat(payload({ kind: 'explain', input: '再讲一次' }))).text()).toContain('好的');
    expect(requestBody(1).reasoning_effort).toBeUndefined();
    expect(requestBody(1).thinking).toEqual({ type: 'disabled' });
  });

  it('exposes memory/profile tools only when the matching capability is on', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('好'), chunk({}, 'stop'), DONE]));
    const setCapabilities = (memory: boolean, personalization: boolean) => server.settings.patch({
      models: [modelRow({ baseUrl: stub?.url, apiKey: 'test-key', model: 'test-model' })],
      capabilities: { memory, personalization },
    });

    setCapabilities(true, false);
    expect(await (await chat(payload())).text()).toContain('好');
    const writeOnly = (requestBody(stub.requests.length - 1).tools ?? []).map(tool => tool.function.name).sort();
    expect(writeOnly).toEqual(['memory_forget', 'memory_save', 'memory_update', 'profile_forget', 'profile_remember', 'read_pages']);
    expect(JSON.stringify(requestBody(0))).not.toMatch(/memory_recall|profile_recall/);

    setCapabilities(false, true);
    expect(await (await chat(payload())).text()).toContain('好');
    const recallOnly = (requestBody(stub.requests.length - 1).tools ?? []).map(tool => tool.function.name).sort();
    expect(recallOnly).toEqual(['memory_recall', 'profile_recall', 'read_pages']);
    expect(JSON.stringify(requestBody(1))).not.toMatch(/memory_save|memory_forget|memory_update|profile_remember|profile_forget/);

    setCapabilities(false, false);
    expect(await (await chat(payload())).text()).toContain('好');
    expect((requestBody(stub.requests.length - 1).tools ?? []).map(tool => tool.function.name)).toEqual(['read_pages']);
  });

  it('offers web_search only when search is on, some service has a key and the model supports tools', async () => {
    const searches: string[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (!String(input).startsWith('https://api.tavily.com/')) return realFetch(input, init);
      searches.push(JSON.parse(String(init?.body)).query);
      return Response.json({ results: [{ title: '搜索结果标题', url: 'https://example.com/a', content: '搜索摘要' }] });
    });
    stub = await startModelStub((body, _index, res) => {
      // The stub hands over the parsed OpenAI-compatible request body.
      const upstream = body as UpstreamBody;
      const offered = (upstream.tools ?? []).some(tool => tool.function.name === 'web_search');
      const answered = upstream.messages?.some(message => message.role === 'tool');
      if (offered && !answered) {
        writeSse(res, [toolCallChunk('web_search', { query: '牛顿定律' }), chunk({}, 'tool_calls'), DONE]);
        return;
      }
      writeSse(res, [textChunk('答案'), chunk({}, 'stop'), DONE]);
    });
    const toolNames = (index: number) => (requestBody(index).tools ?? []).map(tool => tool.function.name);

    await configure(stub.url);
    // On, but no service has a key: no search tool.
    server.settings.patch({ search: { enabled: true, keys: { bocha: '  ' } } });
    expect(await (await chat(payload())).text()).toContain('答案');
    expect(toolNames(0)).toEqual(['read_pages']);
    expect(JSON.stringify(requestBody(0).messages)).not.toContain('web_search');

    server.settings.patch({ search: { enabled: false, keys: { tavily: 't-key' } } });
    expect(await (await chat(payload())).text()).toContain('答案');
    expect(toolNames(1)).toEqual(['read_pages']);

    server.settings.patch({ search: { enabled: true } });
    expect(await (await chat(payload())).text()).toContain('答案');
    expect(toolNames(2)).toEqual(['read_pages', 'web_search']);
    expect(JSON.stringify(requestBody(2).messages)).toContain('web_search');
    expect(searches).toEqual(['牛顿定律']);
    const result = JSON.stringify((requestBody(3).messages ?? []).find(message => message.role === 'tool')?.content);
    expect(result).toContain('搜索结果标题');
    expect(result).toContain('https://example.com/a');
    expect(requestBody(3).tools).toBeUndefined();
    const rules = requestBody(3).messages?.find(message => message.role === 'system')?.content;
    expect(rules).not.toContain('web_search');
    expect(rules).toContain('[标题](链接)');

    const calls = stub.requests.length;
    await configure(stub.url, { toolCalls: false });
    server.settings.patch({ search: { enabled: true, keys: { tavily: 't-key' } } });
    expect(await (await chat(payload())).text()).toContain('答案');
    expect(requestBody(calls).tools).toBeUndefined();
    expect(searches).toHaveLength(1);

    await configure(stub.url);
    expect(await (await chat(payload({ kind: 'explain', input: '讲解本页' }))).text()).toContain('答案');
    expect(requestBody(calls + 1).tools).toBeUndefined();
  });

  it('does not credit memory that was omitted to fit the current question', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('好'), chunk({}, 'stop'), DONE]));
    await configure(stub.url, { toolCalls: false, imageInput: false, contextWindowTokens: 8192 });
    server.settings.patch({ capabilities: { personalization: true } });
    const fact = upsertProfileFact(server.db, { userId: 'nw-user-1', factType: 'language_preference', content: '用中文讲解', confidence: 0.9 });
    const query = '讲解'.repeat(520);
    const request = payload({ input: query, nearbyPages: [], currentPage: { text: '标题', pageNumber: 2 } });
    expect(await (await chat(request)).text()).toContain('好');
    expect(textOf(lastUserParts(requestBody(0)))).not.toContain('## 用户画像');
    expect(server.db.get('SELECT usage_count FROM profile_facts WHERE id = ?', [fact.id])).toEqual({ usage_count: 0 });
  });

  it('injects the memory section into the user message and records a learning event', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('好'), chunk({}, 'stop'), DONE]));
    server.settings.patch({
      models: [modelRow({ baseUrl: stub.url, apiKey: 'test-key', model: 'test-model' })],
      capabilities: { memory: true, personalization: true },
    });
    upsertProfileFact(server.db, { userId: 'nw-user-1', factType: 'language_preference', content: '使用中文讲解', confidence: 0.9 });
    saveMemoryChunk(server.db, 'nw-user-1', { summary: '第五章重点是抽样定理', tags: ['通信原理'] });

    const response = await chat(payload({ input: '抽样定理怎么讲解？' }));
    expect(await response.text()).toContain('好');
    const body = requestBody(0);
    const system = (body.messages ?? []).find(message => message.role === 'system');
    expect(JSON.stringify(system?.content)).not.toContain('用户画像');
    const lastMessage = (body.messages ?? []).at(-1);
    const userText = typeof lastMessage?.content === 'string'
      ? lastMessage.content
      : (lastMessage?.content as Array<{ type: string; text?: string }> ?? []).map(part => part.text ?? '').join('\n');
    expect(userText).toContain('## 用户画像');
    expect(userText).toContain('使用中文讲解');
    expect(server.db.get('SELECT usage_count FROM profile_facts')).toEqual({ usage_count: 1 });
    expect(userText).toContain('第五章重点是抽样定理');
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM memory_learning_events')?.count).toBe(1);
    // Explanations are not learning events.
    expect(await (await chat(payload({ kind: 'explain', input: '讲解本页' }))).text()).toContain('好');
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM memory_learning_events')?.count).toBe(1);
  });

  it('executes memory and profile write tools offered in step one', async () => {
    stub = await startModelStub((_body, index, res) => {
      if (index === 0) {
        writeSse(res, [
          toolCallChunk('memory_save', { summary: '用户正在复习抽样定理' }),
          toolCallChunk('profile_remember', { fact_type: 'prior_knowledge', content: '用户是通信工程专业学生', confidence: 0.9 }, 1, 'call_2'),
          chunk({}, 'tool_calls'), DONE,
        ]);
        return;
      }
      writeSse(res, [textChunk('记下了'), chunk({}, 'stop'), DONE]);
    });
    server.settings.patch({
      models: [modelRow({ baseUrl: stub.url, apiKey: 'test-key', model: 'test-model' })],
      capabilities: { memory: true, personalization: false },
    });
    const response = await chat(payload());
    expect(await response.text()).toContain('记下了');
    expect(stub.requests).toHaveLength(2);
    expect(server.db.get<{ summary: string }>('SELECT summary FROM memory_chunks')).toMatchObject({
      summary: '用户正在复习抽样定理',
    });
    expect(server.db.get<{ content: string }>('SELECT content FROM profile_facts')).toMatchObject({
      content: '用户是通信工程专业学生',
    });
    expect(requestBody(1).tools).toBeUndefined();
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
    await vi.waitFor(() => expect(chatMessages().at(-1)).toMatchObject({ role: 'assistant', status: 'stopped', text: '部分回答' }));
    await vi.waitFor(() => expect(upstreamClosed).toBe(true));
  });

  it('sends the question\'s screenshots as images after the page image and keeps only a note in the model context', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('看到截图了'), chunk({}, 'stop'), DONE]));
    await configure(stub.url);
    const first = saveAttachment(server.db, server.dataDir, sessionId, SCREENSHOT);
    const second = saveAttachment(server.db, server.dataDir, sessionId, SCREENSHOT);
    const response = await chat(payload({ attachments: [first.id, second.id] }));
    expect(await response.text()).toContain('看到截图了');
    const parts = lastUserParts(requestBody(0));
    expect(imagesOf(parts)).toEqual([image, screenshotUrl, screenshotUrl]);
    expect(textOf(parts)).toContain('【用户截图：截图 1 见图片 2；截图 2 见图片 3】');
    await vi.waitFor(() => expect(chatMessages()[0]).toMatchObject({
      role: 'user', text: '本页是什么？\n【附截图 2 张，仅随这条提问发送】',
    }));
  });

  it('sends every attached screenshot: MODEL_MAX_IMAGES only bounds courseware page images', async () => {
    vi.stubEnv('MODEL_MAX_IMAGES', '1');
    try {
      stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('好的'), chunk({}, 'stop'), DONE]));
      await configure(stub.url);
      const ids = Array.from({ length: 5 }, () => saveAttachment(server.db, server.dataDir, sessionId, SCREENSHOT).id);
      expect(await (await chat(payload({ attachments: ids }))).text()).toContain('好的');
      const parts = lastUserParts(requestBody(0));
      expect(imagesOf(parts)).toEqual([image, ...ids.map(() => screenshotUrl)]);
      expect(textOf(parts)).toContain('【用户截图：截图 1 见图片 2；截图 2 见图片 3；截图 3 见图片 4；截图 4 见图片 5；截图 5 见图片 6】');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('tells a text-only question model that screenshots were attached without sending them', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [textChunk('看不到图片'), chunk({}, 'stop'), DONE]));
    await configure(stub.url, { imageInput: false });
    const shot = saveAttachment(server.db, server.dataDir, sessionId, SCREENSHOT);
    expect(await (await chat(payload({ attachments: [shot.id] }))).text()).toContain('看不到图片');
    const parts = lastUserParts(requestBody(0));
    expect(imagesOf(parts)).toEqual([]);
    expect(textOf(parts)).toContain('【用户附了 1 张截图，但当前模型未开启图片输入，看不到截图内容】');
  });

  it('rejects unknown or foreign screenshots and screenshots on an explanation before calling the model', async () => {
    stub = await startModelStub((_body, _index, res) => writeSse(res, [DONE]));
    await configure(stub.url);
    const missing = await chat(payload({ attachments: [randomUUID()] }));
    expect(missing.status).toBe(404);
    expect((await missing.json() as { error: string }).error).toBe('截图不存在或已被删除。');

    const otherSession = randomUUID();
    createSession(server.db, server.dataDir, newSessionInput({
      id: otherSession, documentId: randomUUID(), title: '别的课件', fileName: 'other.pdf', fileType: 'pdf', totalPages: 3,
    }), { content: pdfBytes() });
    const foreign = saveAttachment(server.db, server.dataDir, otherSession, SCREENSHOT);
    expect((await chat(payload({ attachments: [foreign.id] }))).status).toBe(404);

    const own = saveAttachment(server.db, server.dataDir, sessionId, SCREENSHOT);
    expect((await chat(payload({ kind: 'explain', input: '讲解本页', attachments: [own.id] }))).status).toBe(400);
    expect((await chat(payload({ attachments: [own.id, own.id] }))).status).toBe(400);
    expect(stub.requests).toHaveLength(0);
    expect(chatMessages()).toEqual([]);
  });
});
