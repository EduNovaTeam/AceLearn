// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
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

type Block = { id: string; text: string };
const blocksOf = (texts: string[]): Block[] => texts.map((text, index) => ({ id: `b${index}`, text }));
const translatedBlocks = (blocks: Block[]) => blocks.map(block => ({ id: block.id, status: 'translated', text: `译:${block.text}` }));
const page = (overrides: Record<string, unknown> = {}) => ({
  page: 2, source: 'auto', target: 'zh-Hans', blocks: blocksOf(['Signals and systems', 'Fourier series']), ...overrides,
});

function translated(sessionId: string, json: unknown) {
  return server.app.request(`/api/learning/sessions/${sessionId}/translations`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json),
  });
}

interface StubReply { text: string; finishReason?: string }

/** 模型替身：默认把每个文本块译为「译:原文」，记下每次请求的文本块。 */
async function startStub(reply: (blocks: Block[], index: number) => StubReply = blocks => ({
  text: JSON.stringify({ translations: translatedBlocks(blocks) }),
})) {
  const batches: Block[][] = [];
  const modelStub = await startModelStub((body, index, res) => {
    const messages = body['messages'] as Array<{ role?: string; content?: unknown }> | undefined;
    const { blocks } = JSON.parse(String(messages?.at(-1)?.content)) as { blocks: Block[] };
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
    expect((await translated(sessionId, page({ blocks: blocksOf(['x'.repeat(4_001)]) }))).status).toBe(400);
    expect((await translated(sessionId, page({ blocks: blocksOf([...Array<string>(75).fill('x'.repeat(4_000)), 'x']) }))).status).toBe(400);
    expect((await translated(sessionId, page({ blocks: blocksOf(Array<string>(10_001).fill('x')) }))).status).toBe(400);
    const invalid = await translated(sessionId, page({ blocks: [] }));
    expect(invalid.status).toBe(400);
    expect((await invalid.json() as { error: string }).error).toBe('翻译内容无效。');
    expect(modelStub.requests).toHaveLength(0);
  });

  it('translates through the configured model and reuses the persisted page', async () => {
    const { modelStub, batches } = await startStub();
    configure(modelStub.url);
    const { meta } = await upload();
    const sessionId = String(meta.id);
    const first = await translated(sessionId, page());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, blocks: translatedBlocks(page().blocks), complete: true, cached: false });
    expect(modelStub.requests).toHaveLength(1);
    expect(modelStub.requests[0].body).toMatchObject({ model: 'test-model', max_tokens: 4096, temperature: 0.2, response_format: { type: 'json_object' } });
    expect(await (await translated(sessionId, page())).json()).toEqual({ ok: true, blocks: translatedBlocks(page().blocks), complete: true, cached: true });
    expect(modelStub.requests).toHaveLength(1);
    expect((await (await translated(sessionId, page({ source: 'en' }))).json() as { cached: boolean }).cached).toBe(false);
    expect((await (await translated(sessionId, page({ target: 'ja' }))).json() as { cached: boolean }).cached).toBe(false);
    expect(batches).toHaveLength(3);
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM translations')?.count).toBe(2);
  });

  it('splits long pages and aligns reordered model replies by stable ID', async () => {
    const { modelStub, batches } = await startStub(blocks => ({ text: JSON.stringify({ translations: translatedBlocks(blocks).reverse() }) }));
    configure(modelStub.url);
    const { meta } = await upload();
    const blocks = blocksOf(Array.from({ length: 5 }, (_, index) => `${index}`.repeat(1_000)));
    const response = await translated(String(meta.id), page({ blocks }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ complete: true, blocks: translatedBlocks(blocks) });
    expect(batches.map(batch => batch.length)).toEqual([3, 2]);
  });

  it('bounds dense table requests, persists a full-page digest and retries only the unfinished cell', async () => {
    const cells = blocksOf(['Input', 'Output', ...Array.from({ length: 200 }, (_, row) => [`Input ${row}`, `Output ${row}`]).flat()]);
    const { modelStub, batches } = await startStub((blocks, index) => ({
      text: JSON.stringify({ translations: translatedBlocks(blocks.filter(block => index !== 1 || block !== blocks[0])).reverse() }),
    }));
    configure(modelStub.url);
    const { meta } = await upload();
    const id = String(meta.id);
    const input = page({ blocks: cells });
    expect(await (await translated(id, input)).json()).toMatchObject({ complete: false });
    expect(batches.flat()).toEqual(cells);
    expect(batches.every(batch => batch.length <= 64)).toBe(true);
    const remaining = batches[1][0];
    const checkpoint = server.db.get<{ source_hash: string }>('SELECT source_hash FROM translations WHERE session_id = ?', [id]);
    expect(checkpoint?.source_hash).toBe(createHash('sha256').update(JSON.stringify(['auto', cells])).digest('hex'));
    const calls = batches.length;
    expect(await (await translated(id, input)).json()).toMatchObject({ complete: true, cached: false, blocks: translatedBlocks(cells) });
    expect(batches.slice(calls)).toEqual([[remaining]]);
    expect(await (await translated(id, input)).json()).toMatchObject({ complete: true, cached: true, blocks: translatedBlocks(cells) });
    expect(batches).toHaveLength(calls + 1);
  });

  it('resumes independent fragments and invalidates the entire page when another fragment changes', async () => {
    const { modelStub, batches } = await startStub((blocks, index) => ({
      text: JSON.stringify({ translations: translatedBlocks(index === 1 ? blocks.slice(1) : blocks) }),
    }));
    configure(modelStub.url);
    const { meta } = await upload();
    const id = String(meta.id);
    const parts = [blocksOf(['Input', 'Output']), [{ id: 'b2', text: '课程' }, { id: 'b3', text: '时间' }]];
    const request = (index: number, pageHash = 'a'.repeat(64), blocks = parts[index]) =>
      translated(id, page({ blocks, fragment: { index, pageHash } }));
    expect((await request(1, 'invalid')).status).toBe(400);
    expect((await request(-1, 'a'.repeat(64), parts[0])).status).toBe(400);
    expect(await (await request(0)).json()).toMatchObject({ complete: true });
    expect(await (await request(1)).json()).toMatchObject({ complete: false });
    expect(await (await request(0)).json()).toMatchObject({ cached: true, blocks: translatedBlocks(parts[0]) });
    expect(await (await request(1)).json()).toMatchObject({ complete: true, blocks: translatedBlocks(parts[1]) });
    expect(batches).toEqual([parts[0], parts[1], [parts[1][0]]]);
    expect(await (await request(1)).json()).toMatchObject({ cached: true });
    expect(await (await request(0, 'b'.repeat(64))).json()).toMatchObject({ cached: false });
    // A caller-supplied page digest cannot authorize a stale translation for different source text.
    const changed = blocksOf(['Revised', 'Output']);
    expect(await (await request(0, 'b'.repeat(64), changed)).json()).toMatchObject({ cached: false, blocks: translatedBlocks(changed) });
    expect(server.db.get('SELECT COUNT(*) AS n FROM translations')).toEqual({ n: 2 });
    server.db.run('DELETE FROM sessions WHERE id = ?', [id]);
    expect(server.db.get('SELECT 1 FROM translations')).toBeUndefined();
  });

  it('keeps a long section over 30000 characters in one cache entry while bounding each model call', async () => {
    const { modelStub, batches } = await startStub();
    configure(modelStub.url);
    const { meta } = await upload();
    const blocks = blocksOf(Array.from({ length: 16 }, (_, index) => `${index}: ${'a'.repeat(2000)}`));
    const first = await translated(String(meta.id), page({ blocks }));
    expect(await first.json()).toMatchObject({ complete: true, blocks: translatedBlocks(blocks) });
    expect(batches.flat()).toEqual(blocks);
    expect(batches.every(batch => batch.reduce((total, block) => total + block.text.length, 0) <= 3000)).toBe(true);
    expect(await (await translated(String(meta.id), page({ blocks }))).json()).toMatchObject({ cached: true, blocks: translatedBlocks(blocks) });
    expect(server.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM translations')?.count).toBe(1);
  });

  it('persists valid blocks and retries only missing/invalid blocks without caching original fallbacks', async () => {
    const { modelStub, batches } = await startStub((blocks, index) => ({ text: JSON.stringify({ translations: index === 0 ? [
      { id: 'b1', status: 'translated', text: '' }, { id: 'unknown', status: 'translated', text: '多余' },
      { id: 'b0', status: 'translated', text: '信号与系统' },
    ] : translatedBlocks(blocks) }) }));
    configure(modelStub.url);
    const { meta } = await upload();
    expect(await (await translated(String(meta.id), page())).json()).toMatchObject({ complete: false, blocks: [
      { id: 'b0', status: 'translated', text: '信号与系统' }, { id: 'b1', status: 'failed' },
    ] });
    expect(await (await translated(String(meta.id), page())).json()).toMatchObject({ complete: true, blocks: [
      { id: 'b0', status: 'translated', text: '信号与系统' }, { id: 'b1', status: 'translated', text: '译:Fourier series' },
    ] });
    expect(batches[1]).toEqual([page().blocks[1]]);
  });

  it('keeps completed chunks after a later truncated response and resumes from the checkpoint', async () => {
    const { modelStub, batches } = await startStub((blocks, index) => ({
      text: JSON.stringify({ translations: translatedBlocks(blocks) }), finishReason: index === 1 ? 'length' : 'stop',
    }));
    configure(modelStub.url);
    const { meta } = await upload();
    const blocks = blocksOf(['a'.repeat(1800), 'b'.repeat(1800), 'c'.repeat(1800)]);
    expect(await (await translated(String(meta.id), page({ blocks }))).json()).toMatchObject({ complete: false, blocks: [
      translatedBlocks([blocks[0]])[0], { id: 'b1', status: 'failed' }, { id: 'b2', status: 'missing' },
    ] });
    expect(await (await translated(String(meta.id), page({ blocks }))).json()).toMatchObject({ complete: true, blocks: translatedBlocks(blocks) });
    expect(batches).toEqual([[blocks[0]], [blocks[1]], [blocks[1]], [blocks[2]]]);
  });

  it('distinguishes unchanged, duplicate IDs, missing IDs and invalid successful text', async () => {
    const { modelStub, batches } = await startStub((blocks, index) => ({ text: JSON.stringify({ translations: index === 0 ? [
      { id: 'b0', status: 'unchanged' },
      { id: 'b1', status: 'translated', text: '一' }, { id: 'b1', status: 'translated', text: '二' },
      { id: 'b3', status: 'translated', text: 'same text' }, { id: 'b4', status: 'translated', text: 9 },
    ] : translatedBlocks(blocks) }) }));
    configure(modelStub.url);
    const { meta } = await upload();
    const blocks = blocksOf(['不需要翻译', 'duplicate', 'missing', 'same text', 'non string']);
    expect(await (await translated(String(meta.id), page({ blocks }))).json()).toMatchObject({ complete: false, blocks: [
      { id: 'b0', status: 'unchanged', text: '不需要翻译' }, { id: 'b1', status: 'failed' },
      { id: 'b2', status: 'missing' }, { id: 'b3', status: 'failed' }, { id: 'b4', status: 'failed' },
    ] });
    await translated(String(meta.id), page({ blocks }));
    expect(batches[1]).toEqual(blocks.slice(1));
    expect((await translated(String(meta.id), page({ blocks: [blocks[0], blocks[0]] }))).status).toBe(400);
  });

  it('reuses unambiguous legacy cache entries and invalidates changed source text', async () => {
    const { modelStub, batches } = await startStub();
    configure(modelStub.url);
    const { meta } = await upload();
    const hash = createHash('sha256').update(JSON.stringify(['auto', page().blocks.map(block => block.text)])).digest('hex');
    server.db.run(`INSERT INTO translations (session_id,page_number,target_language,source_hash,content,updated_at)
      VALUES (?,2,'zh-Hans',?,?,?)`, [String(meta.id), hash, JSON.stringify(['信号与系统', 'Fourier series']), Date.now()]);
    expect(await (await translated(String(meta.id), page())).json()).toMatchObject({ complete: true, blocks: [
      { id: 'b0', status: 'translated', text: '信号与系统' }, { id: 'b1', status: 'translated', text: '译:Fourier series' },
    ] });
    expect(batches).toEqual([[page().blocks[1]]]);
    const changed = blocksOf(['new source', 'Fourier series']);
    await translated(String(meta.id), page({ blocks: changed }));
    expect(batches[1]).toEqual(changed);
  });

  it('merges late successful checkpoints from overlapping requests', async () => {
    const gate = Promise.withResolvers<void>();
    let arrivals = 0;
    stub = await startModelStub(async (body, index, res) => {
      const messages = body['messages'] as Array<{ content: string }>;
      const { blocks } = JSON.parse(messages.at(-1)!.content) as { blocks: Block[] };
      if (++arrivals === 2) gate.resolve();
      await gate.promise;
      writeSse(res, [textChunk(JSON.stringify({ translations: translatedBlocks([blocks[index % blocks.length]]) })), chunk({}, 'stop'), DONE]);
    });
    configure(stub.url);
    const { meta } = await upload();
    await Promise.all([translated(String(meta.id), page()), translated(String(meta.id), page())]);
    expect(await (await translated(String(meta.id), page())).json()).toMatchObject({ cached: true, complete: true, blocks: translatedBlocks(page().blocks) });
    expect(stub.requests).toHaveLength(2);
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
