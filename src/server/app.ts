/** Hono 应用：本机安全中间件 + 设置/学习/对话路由 + 静态 SPA。 */
import type { HttpBindings } from '@hono/node-server';
import { Hono } from 'hono';
import { SettingsInputError } from '@/lib/settings';
import { registerChatRoutes } from './chat/route';
import type { Db } from './db';
import { fail } from './http/respond';
import { registerLearningRoutes } from './learning/routes';
import { registerProfileRoutes } from './memory/profile-routes';
import type { MemoryWorker } from './memory/worker';
import { localOnlySecurity } from './security';
import { createSettingsStore, type SettingsStore } from './settings';
import { serveStatic } from './static';
import { NativeOpenRegistry, registerNativeOpenRoutes } from './native-open';

export type AppBindings = { Bindings: Partial<HttpBindings> };

export interface AppContext {
  db: Db;
  dataDir: string;
  settings: SettingsStore;
  staticDir?: string;
  allowedOrigins: string[];
  /** 实际监听端口；0 = 未知（测试）。Host 校验用。 */
  port: number;
  /** 记忆流水线调度器（测试可不启动）。 */
  memoryWorker?: MemoryWorker;
  /** 主进程登记的系统打开文档（随机 id → 授权文件）；路由只按 id 读取。 */
  nativeOpen: NativeOpenRegistry;
}

export interface AppContextOptions {
  db: Db;
  dataDir: string;
  settings?: SettingsStore;
  staticDir?: string;
  allowedOrigins?: string[];
  port?: number;
  memoryWorker?: MemoryWorker;
  nativeOpen?: NativeOpenRegistry;
}

export function createContext(options: AppContextOptions): AppContext {
  return {
    db: options.db,
    dataDir: options.dataDir,
    settings: options.settings ?? createSettingsStore(options.db),
    staticDir: options.staticDir,
    allowedOrigins: options.allowedOrigins ?? [],
    port: options.port ?? 0,
    memoryWorker: options.memoryWorker,
    nativeOpen: options.nativeOpen ?? new NativeOpenRegistry(),
  };
}

export function createApp(context: AppContext): Hono<AppBindings> {
  const app = new Hono<AppBindings>();

  app.use('*', localOnlySecurity(context));

  registerNativeOpenRoutes(app, context.nativeOpen);

  app.get('/api/settings', (c) => c.json({ ok: true, settings: context.settings.get() }));
  app.put('/api/settings', async (c) => {
    let body: unknown;
    try { body = await c.req.json(); } catch { return fail('请求格式错误', 400); }
    try {
      const settings = context.settings.patch(body);
      if (!settings.capabilities.memory) context.memoryWorker?.pause();
      return c.json({ ok: true, settings });
    } catch (cause) {
      if (cause instanceof SettingsInputError) return fail(cause.message, 400);
      throw cause;
    }
  });

  registerLearningRoutes(app, context);
  registerChatRoutes(app, context);
  registerProfileRoutes(app, context);

  // 未知 /api 路由统一走信封，绝不回退到 SPA。
  app.all('/api/*', () => fail('接口不存在。', 404));

  if (context.staticDir) {
    app.on(['GET', 'HEAD'], '*', (c) => serveStatic(c, context.staticDir as string));
  }

  app.notFound((_c) => fail('接口不存在。', 404));
  app.onError((cause, _c) => {
    console.error('[SERVER] 未处理的异常：', cause);
    return fail('服务器内部错误，请稍后重试。', 500);
  });

  return app;
}
