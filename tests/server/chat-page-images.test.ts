// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL } from '@/lib/settings';
import { createSession, newSessionInput } from '@/server/learning/store';
import { createTestServer, DONE, chunk, pdfBytes, startModelStub, textChunk, toolCallChunk, writeSse, type ModelStub, type TestServer } from './helpers';

const png = 'data:image/png;base64,iVBORw0KGgo=';
const jpeg = 'data:image/jpeg;base64,/9j/';
let server: TestServer;
let stub: ModelStub | undefined;
let sessionId: string;
let documentId: string;
beforeEach(() => {
  server = createTestServer();
  sessionId = randomUUID(); documentId = randomUUID();
  createSession(server.db, server.dataDir, newSessionInput({
    id: sessionId, documentId, title: 'course', fileName: 'lesson.pdf', fileType: 'pdf', totalPages: 4,
  }), { content: pdfBytes() });
});
afterEach(async () => { await stub?.close(); stub = undefined; server.cleanup(); vi.unstubAllEnvs(); });

function request(extra: Record<string, unknown> = {}) {
  return server.app.request('/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      sessionId, conversationId: sessionId, documentId, requestId: randomUUID(), pageNumber: 2, totalPages: 4,
      kind: 'question', input: 'Read nearby pages', currentPage: { pageNumber: 2, text: 'current', image: png },
      nearbyPages: [{ pageNumber: 1, text: '' }, { pageNumber: 3, text: 'third' }, { pageNumber: 4, text: 'fourth' }],
      history: [], supportsPageImages: true, ...extra,
    }),
  });
}

async function configure(imageInput = true, imagesBefore = 1, imagesAfter = 1) {
  stub = await startModelStub((_body, index, res) => {
    writeSse(res, index === 0
      ? [toolCallChunk('read_pages', { pages: [1, 3, 4] }), chunk({}, 'tool_calls'), DONE]
      : [textChunk('Answer from images'), chunk({}, 'stop'), DONE]);
  });
  server.settings.patch({
    models: [{ ...DEFAULT_MODEL, baseUrl: stub.url, apiKey: 'test', model: 'test', imageInput }],
    capabilities: { memory: false, personalization: false },
    chat: { pagesBefore: 1, pagesAfter: 2, imagesBefore, imagesAfter },
  });
}

type Frame = { type: string; data?: { id: string; requestId: string; pageNumber: number; usedTokens?: number } };
async function consume(response: Response, onFrame: (frame: Frame) => Promise<void>): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let pending = '', all = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true }); all += text; pending += text;
      let end: number;
      while ((end = pending.indexOf('\n\n')) >= 0) {
        const block = pending.slice(0, end); pending = pending.slice(end + 2);
        const data = block.split('\n').find(line => line.startsWith('data: '))?.slice(6);
        if (data && data !== '[DONE]') await onFrame(JSON.parse(data) as Frame);
      }
    }
  } finally { reader.releaseLock(); }
  return all;
}

type WireMessage = { role: string; content: string | null | Array<{ type: string; text?: string; image_url?: { url: string } }> };
function messages(index: number): WireMessage[] {
  return stub!.requests[index]!.body.messages as WireMessage[];
}
function images(index: number) {
  return messages(index).flatMap(message => !Array.isArray(message.content) ? []
    : message.content.filter(part => part.type === 'image_url').map(part => part.image_url!.url));
}

describe('lazy images on the actual OpenAI-compatible wire', () => {
  it('adds requested page image_url parts only to the second model request, reports their budget and never stores base64', async () => {
    vi.stubEnv('AGENT_READ_PAGES_TOKEN_BUDGET', '50000');
    await configure();
    const response = await request({ requestId: 'wire-image-turn' });
    const captures: Frame[] = [];
    const budgets: number[] = [];
    const stream = await consume(response, async frame => {
      if (frame.type === 'data-context-budget') budgets.push(frame.data!.usedTokens!);
      if (frame.type !== 'data-page-image-request') return;
      captures.push(frame);
      expect(frame.data!.requestId).toBe('wire-image-turn');
      expect(stub!.requests).toHaveLength(1);
      const reply = await server.app.request(`/api/chat/page-images/${frame.data!.id}`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' },
        body: JSON.stringify({ image: frame.data!.pageNumber === 1 ? png : jpeg }),
      });
      expect(reply.status).toBe(200);
    });
    expect(captures.map(frame => frame.data!.pageNumber)).toEqual([1, 3]);
    expect(stub!.requests).toHaveLength(2);
    expect(images(0)).toEqual([png]);
    expect(images(1)).toEqual([png, png, jpeg]);
    const attached = messages(1).at(-1)!;
    expect(attached.role).toBe('user');
    expect(attached.content).toEqual([
      { type: 'text', text: 'read_pages — page 1' }, { type: 'image_url', image_url: { url: png } },
      { type: 'text', text: 'read_pages — page 3' }, { type: 'image_url', image_url: { url: jpeg } },
    ]);
    const tool = messages(1).find(message => message.role === 'tool')!;
    expect(typeof tool.content).toBe('string');
    expect(tool.content).toContain('image_attached');
    expect(tool.content).not.toContain('base64');
    expect(tool.content).not.toContain('该页没有可提供的文字');
    expect(stream).not.toContain('base64');
    expect(Math.max(...budgets)).toBeGreaterThan(budgets[0]! + 16_000);
    expect(JSON.stringify(server.db.all('SELECT content FROM chat_messages'))).not.toContain('base64');
    for (const capture of captures) {
      expect((await server.app.request(`/api/chat/page-images/${capture.data!.id}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image: png }),
      })).status).toBe(404);
    }
  });

  it('forwards page images on intermediate and final rounds without recapturing or duplicating them', async () => {
    vi.stubEnv('AGENT_READ_PAGES_TOKEN_BUDGET', '50000');
    stub = await startModelStub((_body, index, res) => {
      writeSse(res, index < 2
        ? [toolCallChunk('read_pages', { pages: index ? [1, 3] : [1] }, 0, `read_${index}`), chunk({}, 'tool_calls'), DONE]
        : [textChunk('Complete'), chunk({}, 'stop'), DONE]);
    });
    server.settings.patch({
      models: [{ ...DEFAULT_MODEL, baseUrl: stub.url, apiKey: 'test', model: 'test', imageInput: true }],
      chat: { imagesBefore: 1, imagesAfter: 1, maxAgentRounds: 3 },
    });
    const pages: number[] = [];
    await consume(await request(), async frame => {
      if (frame.type !== 'data-page-image-request') return;
      const { id, pageNumber } = frame.data!;
      pages.push(pageNumber);
      const response = await server.app.request(`/api/chat/page-images/${id}`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' },
        body: JSON.stringify({ image: pageNumber === 1 ? png : jpeg }),
      });
      expect(response.status).toBe(200);
    });
    expect(pages).toEqual([1, 3]);
    expect(images(1)).toEqual([png, png]);
    expect(images(2)).toEqual([png, png, jpeg]);
  });

  it.each([
    { name: 'no vision', vision: false, capability: true, before: 1, after: 1 },
    { name: 'legacy renderer', vision: true, capability: undefined, before: 1, after: 1 },
    { name: 'text-only renderer', vision: true, capability: false, before: 1, after: 1 },
    { name: 'zero image range', vision: true, capability: true, before: 0, after: 0 },
  ])('never asks the renderer for images with $name', async ({ vision, capability, before, after }) => {
    await configure(vision, before, after);
    const stream = await (await request({ supportsPageImages: capability })).text();
    expect(stream).not.toContain('data-page-image-request');
    expect(stub!.requests).toHaveLength(2);
    expect(images(0)).toEqual(vision ? [png] : []);
    expect(images(1)).toEqual(vision ? [png] : []);
    const tool = messages(1).find(message => message.role === 'tool')!;
    expect(tool.content).toContain('third');
    expect(tool.content).not.toContain('base64');
    expect(tool.content).not.toContain('image_attached');
  });
});
