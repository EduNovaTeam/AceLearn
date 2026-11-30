// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import type { AppBindings, AppContext } from '@/server/app';
import { createApp, createContext } from '@/server/app';
import { openDatabase, type Db } from '@/server/db';
import { createSettingsStore, type SettingsStore } from '@/server/settings';

export interface TestServer {
  app: Hono<AppBindings>;
  context: AppContext;
  settings: SettingsStore;
  db: Db;
  dataDir: string;
  cleanup(): void;
}

export function createTestServer(options: { staticDir?: string; allowedOrigins?: string[] } = {}): TestServer {
  const dataDir = mkdtempSync(join(tmpdir(), 'deckrush-test-'));
  const db = openDatabase(dataDir);
  const settings = createSettingsStore(db);
  const context = createContext({ db, dataDir, settings, ...options });
  const app = createApp(context);
  return {
    app, context, settings, db, dataDir,
    cleanup: () => {
      try { db.close(); } finally { rmSync(dataDir, { recursive: true, force: true }); }
    },
  };
}

export interface ModelStubRequest { body: Record<string, unknown>; url: string; headers: Record<string, string | string[] | undefined> }
export interface ModelStub {
  url: string;
  requests: ModelStubRequest[];
  close(): Promise<void>;
}

/** 最小的 OpenAI 兼容上游：每个请求调用 respond(body, index, res)。 */
export async function startModelStub(respond: (body: Record<string, unknown>, index: number, res: ServerResponse) => void | Promise<void>): Promise<ModelStub> {
  const requests: ModelStubRequest[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : {};
    requests.push({ body, url: req.url ?? '', headers: req.headers });
    await respond(body, requests.length - 1, res);
  });
  const { promise, resolve } = Promise.withResolvers<void>();
  server.listen(0, '127.0.0.1', () => resolve());
  await promise;
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((done) => {
      server.closeAllConnections();
      server.close(() => done());
    }),
  };
}

export function chunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

export function textChunk(text: string): string {
  return chunk({ content: text });
}

export function toolCallChunk(name: string, args: unknown, index = 0, id = 'call_1'): string {
  return chunk({
    role: 'assistant',
    tool_calls: [{ index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  });
}

export const DONE = 'data: [DONE]\n\n';

export function writeSse(res: ServerResponse, parts: string[]): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  for (const part of parts) res.write(part);
  res.end();
}

/** 生成一份合法 PDF 字节（只需 %PDF- 头）。 */
export function pdfBytes(text = 'lesson'): Uint8Array {
  return new TextEncoder().encode(`%PDF-1.7\n% ${text}\n`);
}

export function documentFile(dataDir: string, sessionId: string, fileType = 'pdf'): string {
  return join(dataDir, 'documents', `${sessionId}.${fileType}`);
}
