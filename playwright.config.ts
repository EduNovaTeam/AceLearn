import { defineConfig } from '@playwright/test';
import { E2E_BASE_URL, E2E_SERVER_LOG } from './tests/e2e/support';

/**
 * Browser acceptance against the standalone server (the same server Electron starts). Every run builds the Vue app
 * (E2E_SKIP_BUILD=1 reuses frontend/dist) and starts from an empty data directory.
 * - Default: deterministic model stand-in on 4010, all specs except real-model.spec.ts.
 * - E2E_REAL_MODEL=1: only real-model.spec.ts, against E2E_MODEL_BASE_URL / E2E_MODEL_API_KEY / E2E_MODEL_ID
 *   (supplied at run time, never committed).
 */
const DATA_DIR = './test-results/e2e-data';
const build = process.env.E2E_SKIP_BUILD === '1' ? 'true' : 'npm run build:web';
const REAL_MODEL = process.env.E2E_REAL_MODEL === '1';
const model = REAL_MODEL
  ? { DECKRUSH_MODEL_BASE_URL: process.env.E2E_MODEL_BASE_URL ?? '', DECKRUSH_MODEL_API_KEY: process.env.E2E_MODEL_API_KEY ?? '', DECKRUSH_MODEL_ID: process.env.E2E_MODEL_ID ?? '', MODEL_TIMEOUT_MS: '120000' }
  : { DECKRUSH_MODEL_BASE_URL: 'http://127.0.0.1:4010/v1', DECKRUSH_MODEL_API_KEY: 'test-key', DECKRUSH_MODEL_ID: 'test-vision', MODEL_TIMEOUT_MS: '30000' };

export default defineConfig({
  outputDir: './test-results/browser',
  testDir: './tests/e2e', fullyParallel: false, workers: 1, timeout: 60_000,
  ...(REAL_MODEL ? { testMatch: /real-model\.spec\.ts/ } : { testIgnore: /real-model\.spec\.ts/ }),
  expect: { timeout: 10_000 }, reporter: [['list'], ['html', { open: 'never' }]],
  use: { channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chromium', baseURL: E2E_BASE_URL, locale: 'zh-CN', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    ...(REAL_MODEL ? [] : [{ command: 'node tests/e2e/provider.mjs', port: 4010, reuseExistingServer: false }]),
    { command: `mkdir -p test-results && rm -rf ${DATA_DIR} && ${build} && npx tsx src/server/dev.ts 2>&1 | tee ${E2E_SERVER_LOG}`, url: `${E2E_BASE_URL}/api/settings`, timeout: 240_000, reuseExistingServer: false,
      env: { DECKRUSH_PORT: '3100', DECKRUSH_DATA_DIR: DATA_DIR, DECKRUSH_STATIC_DIR: 'frontend/dist', ...model } },
  ],
});
