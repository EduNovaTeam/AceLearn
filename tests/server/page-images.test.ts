// @vitest-environment node
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppBindings } from '@/server/app';
import { PageImageRegistry, PAGE_IMAGE_TOKEN_COST, type PageImageTurn } from '@/server/chat/page-images';
import { createReadPagesTool, type ReadPagesResult, type ReadPagesState } from '@/server/chat/tools';
import { localOnlySecurity } from '@/server/security';

const png = 'data:image/png;base64,iVBORw0KGgo=';
type Frame = { type: string; data: { id: string; requestId: string; pageNumber: number }; transient: boolean };
const turns: PageImageTurn[] = [];
afterEach(() => { for (const turn of turns.splice(0)) turn.dispose(); vi.useRealTimers(); });

function setup(timeout = 20_000) {
  const registry = new PageImageRegistry(timeout);
  const app = new Hono<AppBindings>();
  app.use('*', localOnlySecurity({ port: 0, allowedOrigins: [] }));
  registry.register(app);
  const abort = new AbortController();
  const turn = registry.createTurn('live-request', abort.signal);
  turns.push(turn);
  const frames: Frame[] = [];
  turn.attach({ write: frame => { frames.push(frame as Frame); } });
  const post = (id: string, image: unknown = png, headers: Record<string, string> = {}) => app.request(`/api/chat/page-images/${id}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ image }),
  });
  return { registry, app, abort, turn, frames, post };
}

function state(turn: PageImageTurn, overrides: Partial<ReadPagesState> = {}): ReadPagesState {
  return { referencePage: 2, totalPages: 4, pagesBefore: 1, pagesAfter: 2,
    pages: new Map([[1, ''], [3, 'three'], [4, 'four']]), budgetTokens: 50_000,
    images: { before: 1, after: 1, turn }, ...overrides };
}

const options = { toolCallId: 'read', messages: [], context: {} };

describe('live page-image broker and read_pages', () => {
  it('captures only requested inclusive image-window edges, deduplicates concurrent calls, and supports blank scans', async () => {
    const { turn, frames, post } = setup();
    const s = state(turn);
    const tool = createReadPagesTool(s, 'en');
    const first = tool.execute!({ pages: [1, 3, 4, 2, 0] }, options) as Promise<ReadPagesResult>;
    const second = tool.execute!({ pages: [1, 1] }, options) as Promise<ReadPagesResult>;
    expect(frames.map(frame => frame.data.pageNumber)).toEqual([1, 3]);
    expect(frames.every(frame => frame.transient && frame.data.requestId === 'live-request')).toBe(true);
    for (const frame of frames) expect((await post(frame.data.id)).status).toBe(200);
    const result = await first;
    expect(result.pages).toEqual([
      { page: 1, image_attached: true }, { page: 3, text: 'three', image_attached: true },
      { page: 4, text: 'four' }, { page: 2, unavailable_reason: '引用页内容已经在对话里' },
      { page: 0, unavailable_reason: '页码超出课件范围（1 至 4）' },
    ]);
    expect((await second).pages).toEqual([{ page: 1, image_attached: true }]);
    expect(JSON.stringify(result)).not.toContain('base64');
    expect(s.budgetTokens).toBe(50_000 - 2 * PAGE_IMAGE_TOKEN_COST - 4);
    const messages = turn.withImages([]);
    expect(messages).toEqual([{ role: 'user', content: [
      { type: 'text', text: 'read_pages — page 1' }, { type: 'file', data: png, mediaType: 'image/png' },
      { type: 'text', text: 'read_pages — page 3' }, { type: 'file', data: png, mediaType: 'image/png' },
    ] }]);
  });

  it('intersects image and text windows and never captures unrequested allowed pages', async () => {
    const { turn, frames, post } = setup();
    const tool = createReadPagesTool(state(turn, { pagesAfter: 0, images: { before: 1, after: 2, turn } }), 'en');
    const result = tool.execute!({ pages: [3] }, options) as Promise<ReadPagesResult>;
    expect((await result).pages[0]?.unavailable_reason).toContain('超出可读范围');
    expect(frames).toEqual([]);
    const blank = tool.execute!({ pages: [1] }, options) as Promise<ReadPagesResult>;
    expect(frames.map(frame => frame.data.pageNumber)).toEqual([1]);
    await post(frames[0]!.data.id);
    expect((await blank).pages).toEqual([{ page: 1, image_attached: true }]);
  });

  it('reserves image budget before rendering and reports budget failure explicitly', async () => {
    const { turn, frames } = setup();
    const s = state(turn, { budgetTokens: PAGE_IMAGE_TOKEN_COST - 1 });
    const result = await createReadPagesTool(s, 'en').execute!({ pages: [1, 3] }, options) as ReadPagesResult;
    expect(frames).toEqual([]);
    expect(result.pages.every(page => page.image_attached === false && page.image_unavailable_reason?.includes('预算'))).toBe(true);
    expect(result.pages[1]?.text).toBe('three');
  });

  it('requires the app origin and a live single-use nonce without allowing extra response fields', async () => {
    const { turn, frames, post } = setup();
    const capture = turn.request(1, () => true);
    const id = frames[0]!.data.id;
    expect((await post(id, png, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(id, png, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post('unknown')).status).toBe(404);
    expect((await post(id)).status).toBe(200);
    expect(await capture).toEqual({ attached: true });
    expect((await post(id)).status).toBe(404);
    turn.dispose();
    expect(turn.withImages([])).toEqual([]);
  });

  it.each([null, 'data:image/png;base64,YWJjZA==', 'https://example.com/p.png', 'data:image/jpeg;base64,iVBORw0KGgo='])(
    'makes unavailable or invalid capture %j explicit and consumes its nonce', async image => {
      const { turn, frames, post } = setup();
      const capture = turn.request(1, () => true);
      const id = frames[0]!.data.id;
      expect((await post(id, image)).status).toBe(image === null ? 200 : 400);
      expect(await capture).toMatchObject({ attached: false, reason: expect.any(String) });
      expect(turn.withImages([])).toEqual([]);
      expect((await post(id)).status).toBe(404);
    });

  it('bounds streamed body bytes without content-length and rejects mismatched response fields', async () => {
    const { turn, frames, app, post } = setup();
    const capture = turn.request(1, () => true);
    const id = frames[0]!.data.id;
    const body = new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(3 * 1024 * 1024 + 65)); controller.close();
    } });
    const response = await app.request(new Request(`http://localhost/api/chat/page-images/${id}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half',
    } as RequestInit));
    expect(response.status).toBe(400);
    expect(await capture).toMatchObject({ attached: false });
    expect((await post(id)).status).toBe(404);
    const other = turn.request(3, () => true);
    const bad = await app.request(`/api/chat/page-images/${frames[1]!.data.id}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image: png, requestId: 'other' }),
    });
    expect(bad.status).toBe(400);
    expect(await other).toMatchObject({ attached: false });
  });

  it('queues an early request until the stream writer attaches and drops it on abort', async () => {
    const registry = new PageImageRegistry();
    const app = new Hono<AppBindings>();
    registry.register(app);
    const abort = new AbortController();
    const turn = registry.createTurn('early', abort.signal);
    turns.push(turn);
    const capture = turn.request(3, () => true);
    const frames: Frame[] = [];
    turn.attach({ write: frame => frames.push(frame as Frame) });
    expect(frames.map(frame => frame.data.pageNumber)).toEqual([3]);
    const response = await app.request(`/api/chat/page-images/${frames[0]!.data.id}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image: png }),
    });
    expect(response.status).toBe(200);
    expect(await capture).toEqual({ attached: true });
    const abandoned = registry.createTurn('abandoned', abort.signal);
    turns.push(abandoned);
    const pending = abandoned.request(1, () => true);
    abort.abort();
    const afterAbort: unknown[] = [];
    abandoned.attach({ write: frame => afterAbort.push(frame) });
    expect(await pending).toMatchObject({ attached: false });
    expect(afterAbort).toEqual([]);
  });

  it('rejects a response whose body finishes after its turn times out', async () => {
    vi.useFakeTimers();
    const { turn, frames, app } = setup();
    const capture = turn.request(1, () => true);
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(stream) { controller = stream; } });
    const response = app.request(new Request(`http://localhost/api/chat/page-images/${frames[0]!.data.id}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half',
    } as RequestInit));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await capture).toMatchObject({ attached: false });
    controller.enqueue(new TextEncoder().encode(JSON.stringify({ image: png })));
    controller.close();
    expect((await response).status).toBe(404);
    expect(turn.withImages([])).toEqual([]);
  });


  it('cleans up aborted, timed-out and completed turns; a new turn never reuses their captures', async () => {
    vi.useFakeTimers();
    const { registry, turn, abort, frames, post } = setup();
    const timedOut = turn.request(1, () => true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await timedOut).toMatchObject({ attached: false, reason: '页面图片请求超时。' });
    expect((await post(frames[0]!.data.id)).status).toBe(404);
    const aborted = turn.request(3, () => true);
    abort.abort();
    expect(await aborted).toMatchObject({ attached: false });
    expect((await post(frames[1]!.data.id)).status).toBe(404);
    const next = registry.createTurn('next-request', new AbortController().signal);
    turns.push(next);
    const nextFrames: Frame[] = [];
    next.attach({ write: frame => nextFrames.push(frame as Frame) });
    const pending = next.request(1, () => true);
    expect(nextFrames[0]!.data.id).not.toBe(frames[0]!.data.id);
    expect(nextFrames[0]!.data.requestId).toBe('next-request');
    next.dispose();
    expect(await pending).toMatchObject({ attached: false });
    expect((await post(nextFrames[0]!.data.id)).status).toBe(404);
    expect(vi.getTimerCount()).toBe(0);
  });
});
