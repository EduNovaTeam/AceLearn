// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MODEL } from '@/lib/settings';
import { TRANSLATION_LANGUAGES } from '@/server/learning/languages';
import { TRANSLATION_LANGUAGES as WEB_LANGUAGES } from '../../frontend/src/lib/translation/languages.js';
import {
  createTestServer, DONE, chunk, pdfBytes, startModelStub, textChunk, writeSse, type ModelStub, type TestServer,
} from './helpers';

let server: TestServer;
let stub: ModelStub | undefined;
beforeEach(() => { server = createTestServer(); });
afterEach(async () => {
  await stub?.close();
  stub = undefined;
  server.cleanup();
});

async function upload(overrides: Record<string, unknown> = {}) {
  const meta = {
    id: randomUUID(), documentId: randomUUID(), title: '第一课.pdf', fileName: '第一课.pdf', fileType: 'pdf', totalPages: 3,
    ...overrides,
  };
  const form = new FormData();
  form.set('session', JSON.stringify(meta));
  form.set('file', new Blob([pdfBytes() as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), String(meta.fileName));
  const response = await server.app.request('/api/learning/sessions', { method: 'POST', body: form });
  return { response, meta };
}

function configure(url: string) {
  server.settings.patch({ models: [{ ...DEFAULT_MODEL, baseUrl: url, apiKey: 'test-key', model: 'test-model' }] });
}

const page = (overrides: Record<string, unknown> = {}) => ({
  page: 2, source: 'auto', target: 'zh-Hans', blocks: ['Signals and systems', 'Fourier series'], ...overrides,
});

function translated(sessionId: string, json: unknown) {
  return server.app.request(`/api/learning/sessions/${sessionId}/translations`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json),
  });
}

interface StubReply { text: string; finishReason?: string }

/** 模型替身：默认把每个文本块译为「译:原文」，记下每次请求的文本块。 */
async function startStub(reply: (blocks: string[], index: number) => StubReply = blocks => ({
  text: JSON.stringify({ translations: blocks.map(block => `译:${block}`) }),
})) {
  const batches: string[][] = [];
  const modelStub = await startModelStub((body, index, res) => {
    const messages = body['messages'] as Array<{ role?: string; content?: unknown }> | undefined;
    const { blocks } = JSON.parse(String(messages?.at(-1)?.content)) as { blocks: string[] };
    batches.push(blocks);
    const { text, finishReason = 'stop' } = reply(blocks, index);
    writeSse(res, [textChunk(text), chunk({}, finishReason), DONE]);
  });
  stub = modelStub;
  return { modelStub, batches };
}

describe('courseware translation route', () => {
  it('rejects invalid input, unknown sessions and pages out of range before calling the model', async () => {
    const { modelStub } = await startStub();
    configure(modelStub.url);
    const { response, meta } = await upload();
    expect(response.status).toBe(200);
    const sessionId = String(meta.id);

    const unknown = await translated(randomUUID(), page());
    expect(unknown.status).toBe(404);
    expect((await unknown.json() as { error: string }).error).toBe('会话不存在或已被删除。');
    expect((await translated(sessionId, page({ page: 4 }))).status).toBe(400);
    expect((await translated(sessionId, page({ target: 'xx' }))).status).toBe(400);
    expect((await translated(sessionId, page({ source: 'xx' }))).status).toBe(400);
    expect((await translated(sessionId, page({ blocks: ['x'.repeat(4_001)] }))).status).toBe(400);
    expect((await translated(sessionId, page({ blocks: Array.from({ length: 8 }, () => 'x'.repeat(4_000)) }))).status).toBe(400);
    const invalid = await translated(sessionId, page({ blocks: [] }));
    expect(invalid.status).toBe(400);
    expect((await invalid.json() as { error: string }).error).toBe('翻译内容无效。');
    expect(modelStub.requests).toHaveLength(0);
  });

  it('translates a page through the configured model, then serves the same text from the cache', async () => {
    const { modelStub, batches } = await startStub();
    configure(modelStub.url);
    const { meta } = await upload();
    const sessionId = String(meta.id);

    const first = await translated(sessionId, page());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      ok: true, translations: ['译:Signals and systems', '译:Fourier series'], cached: false,
    });
    expect(modelStub.requests).toHaveLength(1);
    const body = modelStub.requests[0].body;
    expect(body).toMatchObject({ model: 'test-model', max_tokens: 4096, temperature: 0.2, response_format: { type: 'json_object' } });
    const messages = body['messages'] as Array<{ role: string; content: string }>;
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('课件翻译引擎');
    expect(messages[0].content).toContain('翻译成Simplified Chinese');

    // 同一页、同样的原文与语言：直接取缓存，不调用模型。
    expect(await (await translated(sessionId, page())).json()).toEqual({
      ok: true, translations: ['译:Signals and systems', '译:Fourier series'], cached: true,
    });
    expect(modelStub.requests).toHaveLength(1);
    // 源语言或原文变了重新翻译；另一种目标语言另存一份。
    expect((await (await translated(sessionId, page({ source: 'en' }))).json() as { cached: boolean }).cached).toBe(false);
    expect((await (await translated(sessionId, page({ target: 'ja' }))).json() as { cached: boolean }).cached).toBe(false);
    expect(batches).toHaveLength(3);
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM translations')?.count).toBe(2);
  });

  it('splits a long page into several requests and keeps the block order', async () => {
    const { modelStub, batches } = await startStub();
    configure(modelStub.url);
    const { meta } = await upload();
    const blocks = Array.from({ length: 5 }, (_value, index) => `${index}`.repeat(1_000));

    const response = await translated(String(meta.id), page({ blocks }));
    expect(response.status).toBe(200);
    expect((await response.json() as { translations: string[] }).translations).toEqual(blocks.map(block => `译:${block}`));
    expect(batches.map(batch => batch.length)).toEqual([3, 2]);
    expect(modelStub.requests).toHaveLength(2);
  });

  it('fails without caching when the model output does not match the blocks, and keeps a blank item as the original', async () => {
    const replies: StubReply[] = [
      { text: JSON.stringify({ translations: ['只有一项'] }) },
      { text: JSON.stringify({ translations: ['截断'] }), finishReason: 'length' },
      { text: '不是 JSON' },
      { text: JSON.stringify({ translations: ['信号与系统', ''] }) },
    ];
    const { modelStub } = await startStub((_blocks, index) => replies[index]);
    configure(modelStub.url);
    const { meta } = await upload();
    const sessionId = String(meta.id);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const failed = await translated(sessionId, page());
      expect(failed.status).toBe(503);
      expect((await failed.json() as { error: string }).error).toBe('翻译失败，请稍后重试。');
    }
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM translations')?.count).toBe(0);

    const kept = await translated(sessionId, page());
    expect(kept.status).toBe(200);
    expect((await kept.json() as { translations: string[] }).translations).toEqual(['信号与系统', 'Fourier series']);
  });

  it('answers 503 with the unconfigured-model text while no model is available', async () => {
    const { meta } = await upload();
    const response = await translated(String(meta.id), page());
    expect(response.status).toBe(503);
    expect((await response.json() as { error: string }).error)
      .toBe('尚未配置模型，请在「设置 → 模型」中填写接口地址、API Key 和模型。');
  });

  it('removes the cached translations together with the session', async () => {
    const { modelStub } = await startStub();
    configure(modelStub.url);
    const { meta } = await upload();
    await translated(String(meta.id), page());
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM translations')?.count).toBe(1);

    expect((await server.app.request(`/api/learning/sessions/${meta.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM translations')?.count).toBe(0);
  });
});

describe('translation settings and quotes', () => {
  const settings = (body: unknown) => server.app.request('/api/learning/settings', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  it('stores the translation settings and rejects unknown languages', async () => {
    const translation = { showOriginal: false, sourceLanguage: 'en', targetLanguage: 'browser' };
    expect((await settings({ translation })).status).toBe(200);
    expect((await settings({ translation: { ...translation, targetLanguage: 'klingon' } })).status).toBe(400);
    expect((await settings({ translation: { ...translation, sourceLanguage: 'browser' } })).status).toBe(400);
    expect((await settings({ translation: { showOriginal: 'yes', sourceLanguage: 'auto', targetLanguage: 'zh-Hans' } })).status)
      .toBe(400);
    const state = await (await server.app.request('/api/learning/state')).json() as { settings: { translation: unknown } };
    expect(state.settings.translation).toEqual(translation);
  });

  it('keeps a quote of the translated text marked as such', async () => {
    const { meta } = await upload();
    const quote = { id: 'q1', text: '信号与系统', kind: 'page', page: 2, start: 0, length: 5, layer: 'translation' };
    const message = {
      id: randomUUID(), documentId: meta.documentId, conversationId: meta.id, sequence: 0, role: 'user', pageNumber: 2, kind: 'question',
      content: '这是什么？', status: 'completed', requestId: randomUUID(), quotes: [quote],
    };
    const saved = await server.app.request(`/api/learning/sessions/${meta.id}/messages`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [message] }),
    });
    expect(saved.status).toBe(200);
    const body = await (await server.app.request(`/api/learning/sessions/${meta.id}`)).json() as { messages: Array<{ quotes: unknown[] }> };
    expect(body.messages[0].quotes).toEqual([quote]);
  });
});

describe('translation languages', () => {
  it('offers the same codes as the web app', () => {
    expect(Object.keys(TRANSLATION_LANGUAGES)).toEqual(WEB_LANGUAGES);
  });
});
