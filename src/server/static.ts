/**
 * 静态 SPA：serve staticDir 下的文件；非 /api 的 GET/HEAD 未命中文件时回退 index.html。
 * 路径解析限制在 staticDir 内（防目录穿越）。
 */
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { Context, Env } from 'hono';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

async function existingFile(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? path : null;
  } catch {
    return null;
  }
}

export async function serveStatic<E extends Env>(c: Context<E>, staticDir: string): Promise<Response> {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return new Response('Not Found', { status: 404 });
  const url = new URL(c.req.url);
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return new Response('Not Found', { status: 404 });
  const root = resolve(staticDir);
  let relative: string;
  try {
    relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    return new Response('Not Found', { status: 404 });
  }
  if (relative.includes('\0')) return new Response('Not Found', { status: 404 });
  const index = resolve(root, 'index.html');
  const candidate = relative ? resolve(root, relative) : index;
  const inside = candidate === root || candidate.startsWith(`${root}${sep}`);
  const file = inside ? await existingFile(candidate) : null;
  const target = file ?? await existingFile(index);
  if (!target) return new Response('Not Found', { status: 404 });
  const body = await readFile(target);
  return new Response(c.req.method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'Content-Type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
