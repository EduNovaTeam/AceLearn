/**
 * 系统文档打开的授权队列：主进程收到（冷启动 argv、第二实例、macOS open-file、File→Open）的课件路径在这里登记，
 * 页面只拿得到随机 id 与同源读取地址 `/api/native-open/<id>`；服务端从不接受请求里自带的任意路径。
 *
 * - 登记时只放行普通文件，扩展名限 pdf / pptx / docx / md / markdown。
 * - 同一路径每次明确打开都是新请求（新 id），读取请求不会消费条目；页面处理成功或失败后调用 acknowledge 释放。
 * - 条目只存在于内存，退出即消失。
 */
import { randomUUID } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { basename, extname, isAbsolute } from 'node:path';
import { Readable } from 'node:stream';
import type { Hono } from 'hono';
import type { AppBindings } from './app';
import { fail } from './http/respond';

export const NATIVE_OPEN_EXPIRED = '文件打开请求已失效，请重新打开该文件。';
export const NATIVE_OPEN_DOCUMENT_MISSING = '找不到课件文件，它可能已被移动、改名或删除。';

const CONTENT_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
};

/** 系统入口接受的文档扩展名（小写，带点）。 */
export const NATIVE_OPEN_EXTENSIONS: readonly string[] = Object.keys(CONTENT_TYPES);

export interface NativeOpenDocument {
  id: string;
  path: string;
  name: string;
}

/** 给页面的最小信息：读取地址同源、随机 id 短期有效；文件字节只经该地址读取，不经 IPC。 */
export interface NativeOpenItem {
  id: string;
  path: string;
  name: string;
  url: string;
}

export class NativeOpenRegistry {
  private readonly documents = new Map<string, NativeOpenDocument>();

  /**
   * 登记一份课件。路径必须是绝对路径（主进程的解析函数负责把相对路径/URI 归一化），且是受支持类型的普通文件。
   * 同一路径重复登记会得到不同的 id，符合「每次明确打开都是一次新请求」。
   */
  add(path: string): NativeOpenDocument | null {
    if (typeof path !== 'string' || !path || !isAbsolute(path)) return null;
    if (!CONTENT_TYPES[extname(path).toLowerCase()]) return null;
    let stats;
    try { stats = statSync(path); } catch { return null; }
    if (!stats.isFile()) return null;
    const document: NativeOpenDocument = { id: randomUUID(), path, name: basename(path) };
    this.documents.set(document.id, document);
    return document;
  }

  /** 等待页面处理的条目（插入顺序）；读取不会移除。 */
  pending(): NativeOpenItem[] {
    return [...this.documents.values()].map(document => ({ ...document, url: `/api/native-open/${document.id}` }));
  }

  /** 服务端按 id 找到被授权的文件；未知或已释放的 id 为 undefined。 */
  get(id: string): NativeOpenDocument | undefined {
    return this.documents.get(id);
  }

  /** 页面完成（成功或失败）后释放；重复释放无副作用。 */
  acknowledge(id: string): void {
    this.documents.delete(id);
  }

  clear(): void {
    this.documents.clear();
  }

  get size(): number {
    return this.documents.size;
  }
}

function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `inline; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * GET /api/native-open/:id：按授权 id 读取课件字节。id 不是路径，未知/已释放一律 404。
 * 只在本机安全中间件之后注册；不提供任意路径或目录访问。
 */
export function registerNativeOpenRoutes(app: Hono<AppBindings>, registry: NativeOpenRegistry): void {
  app.on(['GET', 'HEAD'], '/api/native-open/:id', (c) => {
    const document = registry.get(c.req.param('id'));
    if (!document) return fail(NATIVE_OPEN_EXPIRED, 404);
    let size: number;
    try {
      const stats = statSync(document.path);
      if (!stats.isFile()) return fail(NATIVE_OPEN_DOCUMENT_MISSING, 410);
      size = stats.size;
    } catch {
      return fail(NATIVE_OPEN_DOCUMENT_MISSING, 410);
    }
    const headers = {
      'Content-Type': CONTENT_TYPES[extname(document.path).toLowerCase()],
      'Content-Length': String(size),
      'Content-Disposition': contentDisposition(document.name),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (c.req.method === 'HEAD') return new Response(null, { status: 200, headers });
    return new Response(Readable.toWeb(createReadStream(document.path)) as ReadableStream<Uint8Array>, {
      status: 200,
      headers,
    });
  });
}
