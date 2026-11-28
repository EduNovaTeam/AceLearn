/** 开发 / e2e 独立入口：环境变量见仓库 README（DECKRUSH_DATA_DIR / DECKRUSH_PORT / …）。 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { startServer } from './index';

const dataDir = resolve(process.env['DECKRUSH_DATA_DIR'] ?? './.data');
const port = Number(process.env['DECKRUSH_PORT'] ?? 3000);
const configuredStatic = process.env['DECKRUSH_STATIC_DIR'];
const defaultStatic = resolve('frontend/dist');
const staticDir = configuredStatic
  ? (existsSync(configuredStatic) ? resolve(configuredStatic) : undefined)
  : (existsSync(defaultStatic) ? defaultStatic : undefined);
const allowedOrigins = (process.env['DECKRUSH_ALLOWED_ORIGINS'] ?? '')
  .split(',').map((origin) => origin.trim()).filter(Boolean);

const running = await startServer({ dataDir, port, staticDir, allowedOrigins });
console.log(`DeckRush server listening on ${running.url} (data: ${dataDir})`);

let stopping = false;
const shutdown = (): void => {
  if (stopping) return;
  stopping = true;
  void running.close().then(() => process.exit(0), () => process.exit(1));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
