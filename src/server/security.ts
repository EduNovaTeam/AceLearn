/**
 * 仅本机可用的安全边界：监听回环地址；Host 必须是本机（防 DNS rebinding）；
 * 写请求拒绝 cross-site 与未授权 Origin（无 CORS 头）。
 */
import type { Context, Env, MiddlewareHandler, Next } from 'hono';
import { fail } from './http/respond';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export interface SecurityOptions {
  /** 实际监听端口；0 = 未知（测试/未监听），只校验主机名。 */
  port: number;
  allowedOrigins: string[];
}

function normalizeOrigin(value: string): string {
  const origin = value.trim().replace(/\/+$/, '').toLowerCase();
  const http = 'http://';
  if (origin.startsWith(http) && origin.endsWith(':80') && LOCAL_HOSTNAMES.has(origin.slice(http.length, -3))) {
    return origin.slice(0, -3);
  }
  return origin;
}

function requestHost(request: Request, url: URL): { hostname: string; port: number } | null {
  const header = request.headers.get('host') ?? url.host;
  try {
    const parsed = new URL(`http://${header}`);
    return { hostname: parsed.hostname.toLowerCase(), port: parsed.port ? Number(parsed.port) : 80 };
  } catch {
    return null;
  }
}

export function localOnlySecurity<E extends Env>(options: SecurityOptions): MiddlewareHandler<E> {
  return async (c: Context<E>, next: Next): Promise<Response | void> => {
    const url = new URL(c.req.url);
    const host = requestHost(c.req.raw, url);
    if (!host || !LOCAL_HOSTNAMES.has(host.hostname) || (options.port > 0 && host.port !== options.port)) {
      return fail('请求的主机名不被允许。', 403);
    }
    if (!MUTATING.has(c.req.method.toUpperCase())) return next();

    if ((c.req.header('sec-fetch-site') ?? '').trim().toLowerCase() === 'cross-site') {
      return fail('跨站请求被拒绝。', 403);
    }
    const origin = c.req.header('origin');
    if (origin) {
      const allowed = new Set([normalizeOrigin(url.origin), ...options.allowedOrigins.map(normalizeOrigin)]);
      if (!allowed.has(normalizeOrigin(origin))) return fail('请求来源不被允许。', 403);
    }
    return next();
  };
}
