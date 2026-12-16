/** 服务端入口：Electron 主进程与开发/测试共用。 */
import { serve, type ServerType } from '@hono/node-server';
import { createApp, createContext } from './app';
import { openDatabase } from './db';
import { MemoryWorker } from './memory/worker';
import { NativeOpenRegistry } from './native-open';
import { createSettingsStore, type SettingsStore } from './settings';

export interface ServerOptions {
  dataDir: string;
  /** 构建后的 SPA 目录（frontend/dist）；非 /api 的 GET 回退到 index.html。 */
  staticDir?: string;
  /** 默认 '127.0.0.1'；仅本机可用。 */
  host?: string;
  /** 默认 0（随机端口）；被占用时抛错，由调用方用 0 重试。 */
  port?: number;
  /** 额外允许的 Origin（开发时 Vite 地址）。 */
  allowedOrigins?: string[];
  /** 主进程持有同一队列，用于登记系统打开的文件；不传时创建一个空队列。 */
  nativeOpen?: NativeOpenRegistry;
}

export interface RunningServer {
  url: string;
  port: number;
  settings: SettingsStore;
  close(): Promise<void>;
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const dataDir = options.dataDir;
  const db = openDatabase(dataDir);
  const settings = createSettingsStore(db);
  settings.seedFromEnvironment();
  const memoryWorker = new MemoryWorker(db, settings);
  const context = createContext({
    db,
    dataDir,
    settings,
    staticDir: options.staticDir,
    allowedOrigins: options.allowedOrigins ?? [],
    port: 0,
    memoryWorker,
    nativeOpen: options.nativeOpen ?? new NativeOpenRegistry(),
  });
  const app = createApp(context);
  const host = options.host ?? '127.0.0.1';

  let server: ServerType | undefined;
  try {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    server = serve({ fetch: app.fetch, hostname: host, port: options.port ?? 0 }, (info) => {
      context.port = info.port;
      resolve();
    });
    server.once('error', reject);
    await promise;
  } catch (cause) {
    await memoryWorker.stop();
    db.close();
    throw cause;
  }

  if (!server) throw new Error('服务器未启动。');
  memoryWorker.start();
  const listening = server;
  let closed: Promise<void> | undefined;
  return {
    url: `http://${host}:${context.port}`,
    port: context.port,
    settings,
    close: () => {
      if (closed) return closed;
      const done = Promise.withResolvers<Error | undefined>();
      closed = Promise.all([done.promise, memoryWorker.stop()]).then(([error]) => {
        db.close();
        if (error) throw error;
      });
      listening.close(error => done.resolve(error));
      // A still-running answer stream would otherwise keep close() waiting after the window is gone.
      if ('closeAllConnections' in listening) listening.closeAllConnections();
      return closed;
    },
  };
}

export { createApp, createContext } from './app';
export type { AppBindings, AppContext } from './app';
export { openDatabase, type Db } from './db';
export { createSettingsStore, ModelNotConfiguredError, SettingsStore } from './settings';
