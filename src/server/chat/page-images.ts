/** Per-app nonce registry; images live only for the requesting turn, never in tool JSON or storage. */
import { randomUUID } from 'node:crypto';
import type { ModelMessage, UIMessageStreamWriter } from 'ai';
import type { Hono } from 'hono';
import { z } from 'zod';
import { pageImageSchema } from '@/lib/ai/request';
import type { AppBindings } from '@/server/app';
import { readBody } from '@/server/http/request';
import { fail } from '@/server/http/respond';
import { DEFAULT_IMAGE_TOKENS } from './tokens';

export interface PageImageResult { attached: boolean; reason?: string }
type Pending = { finish: (image: string | null, reason?: string) => boolean };
type ImageRequest = { type: 'data-page-image-request'; data: { id: string; requestId: string; pageNumber: number }; transient: true };
const responseSchema = z.object({ image: pageImageSchema.nullable() }).strict();
const MAX_RESPONSE_BYTES = 3 * 1024 * 1024 + 64;
export const PAGE_IMAGE_TOKEN_COST = DEFAULT_IMAGE_TOKENS + 64;

export class PageImageRegistry {
  private pending = new Map<string, Pending>();

  constructor(private timeoutMs = 20_000) {}

  createTurn(requestId: string, signal: AbortSignal): PageImageTurn {
    return new PageImageTurn(this.pending, requestId, signal, this.timeoutMs);
  }

  register(app: Hono<AppBindings>): void {
    app.post('/api/chat/page-images/:id', async c => {
      const id = c.req.param('id');
      const pending = this.pending.get(id);
      if (!pending) return fail('页面图片请求已失效。', 404);
      let parsed: ReturnType<typeof responseSchema.safeParse> | undefined;
      // Consume the nonce before reading: concurrent replies cannot both win.
      this.pending.delete(id);
      try {
        if (c.req.header('content-type')?.split(';')[0].trim() === 'application/json') {
          const body = await readBody(c.req.raw, MAX_RESPONSE_BYTES);
          if (body) parsed = responseSchema.safeParse(JSON.parse(Buffer.from(body).toString('utf8')));
        }
      } catch { /* A malformed or interrupted response is a failed capture. */ }
      if (!parsed?.success) {
        pending.finish(null, '页面图片响应无效。');
        return fail('页面图片响应无效。', 400);
      }
      // The turn may have ended while its response body was being read.
      if (!pending.finish(parsed.data.image)) return fail('页面图片请求已失效。', 404);
      return c.json({ ok: true });
    });
  }
}

export class PageImageTurn {
  private writer?: Pick<UIMessageStreamWriter, 'write'>;
  private queued: ImageRequest[] = [];
  private captures = new Map<number, Promise<PageImageResult>>();
  private images = new Map<number, string>();
  private cleanup = new Set<() => void>();
  private closed = false;
  private readonly abort = () => this.dispose();

  constructor(private pending: Map<string, Pending>, private requestId: string,
    private signal: AbortSignal, private timeoutMs: number) {
    if (signal.aborted) this.closed = true;
    else signal.addEventListener('abort', this.abort, { once: true });
  }

  attach(writer: Pick<UIMessageStreamWriter, 'write'>): void {
    if (this.closed) return;
    this.writer = writer;
    for (const request of this.queued) writer.write(request);
    this.queued.length = 0;
  }

  request(page: number, reserve: (tokens: number) => boolean): Promise<PageImageResult> {
    if (this.closed) return Promise.resolve({ attached: false, reason: '页面图片请求已失效。' });
    const previous = this.captures.get(page);
    if (previous) return previous;
    if (!reserve(PAGE_IMAGE_TOKEN_COST)) {
      const rejected = Promise.resolve({ attached: false, reason: '图片上下文预算已用尽，请直接基于已有内容回答。' });
      this.captures.set(page, rejected);
      return rejected;
    }
    const id = randomUUID();
    const { promise, resolve } = Promise.withResolvers<PageImageResult>();
    let settled = false;
    const finish = (image: string | null, reason = '页面图片不可用。') => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      this.pending.delete(id);
      this.cleanup.delete(cancel);
      this.queued = this.queued.filter(request => request.data.id !== id);
      if (image && !this.closed) this.images.set(page, image);
      resolve(image && !this.closed ? { attached: true } : { attached: false, reason });
      return true;
    };
    const cancel = () => finish(null, '页面图片请求已失效。');
    const timer = setTimeout(() => finish(null, '页面图片请求超时。'), this.timeoutMs);
    this.pending.set(id, { finish });
    this.cleanup.add(cancel);
    this.captures.set(page, promise);
    const request: ImageRequest = { type: 'data-page-image-request', data: { id, requestId: this.requestId, pageNumber: page }, transient: true };
    if (this.writer) this.writer.write(request);
    else this.queued.push(request);
    return promise;
  }

  /** The SDK retains the messages from each step. Only append newly captured user image parts. */
  withImages(messages: ModelMessage[]): ModelMessage[] {
    if (!this.images.size) return messages;
    const content: Array<{ type: 'text'; text: string } | { type: 'file'; data: string; mediaType: string }> = [];
    for (const [page, image] of this.images) {
      content.push({ type: 'text', text: `read_pages — page ${page}` },
        { type: 'file', data: image, mediaType: image.startsWith('data:image/jpeg;') ? 'image/jpeg' : 'image/png' });
    }
    this.images.clear();
    return [...messages, { role: 'user', content }];
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.signal.removeEventListener('abort', this.abort);
    for (const cancel of this.cleanup) cancel();
    this.images.clear();
    this.captures.clear();
    this.queued.length = 0;
    this.writer = undefined;
  }
}
