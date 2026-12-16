// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHAT_LIMITS, DEFAULT_CHAT_SETTINGS, DEFAULT_MODEL, DEFAULT_READING_SETTINGS, DEFAULT_SEARCH_SETTINGS, MARKDOWN_HEADING_DEPTH,
  MODEL_FEATURES, SEARCH_MAX_RESULTS, SEARCH_PROVIDERS, normalizeSettings, type AppSettings, type ModelConfig,
} from '@/lib/settings';
import { CHAT_LIMITS as FRONTEND_CHAT_LIMITS, DEFAULT_CHAT_SETTINGS as FRONTEND_CHAT_DEFAULTS } from '../../frontend/src/lib/learning/chat-settings.js';
import {
  DEFAULT_READING_SETTINGS as FRONTEND_READING_DEFAULTS, MARKDOWN_HEADING_DEPTH as FRONTEND_HEADING_DEPTH,
} from '../../frontend/src/lib/learning/reading-settings.js';
import {
  DEFAULT_SEARCH_SETTINGS as FRONTEND_SEARCH_DEFAULTS, SEARCH_MAX_RESULTS as FRONTEND_SEARCH_RANGE,
  SEARCH_PROVIDERS as FRONTEND_SEARCH_PROVIDERS,
} from '../../frontend/src/lib/learning/search-settings.js';
import { createTestServer, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => server.cleanup());

function row(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return { ...DEFAULT_MODEL, ...overrides };
}

async function put(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return server.app.request('/api/settings', {
    method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}

interface SettingsResponse { ok: boolean; settings: AppSettings }

describe('app settings v2', () => {
  it('returns one default model row and default feature references', async () => {
    const response = await server.app.request('/api/settings');
    expect(response.status).toBe(200);
    const body = await response.json() as SettingsResponse;
    expect(body.ok).toBe(true);
    expect(body.settings).toEqual({
      theme: 'rose-pine-dawn',
      language: 'auto',
      hoverHints: true,
      uiFontSize: 14,
      shortcuts: {},
      models: [row()],
      features: {
        explain: 'default', question: 'default', compaction: 'default',
        memoryExtract: 'default', memoryConsolidate: 'default', translate: 'default',
      },
      capabilities: { contextCompaction: true, memory: true, personalization: true },
      chat: { pagesBefore: 5, pagesAfter: 5, imagesBefore: 0, imagesAfter: 0, maxScreenshots: 3, maxQuotes: 4, maxAgentRounds: 2 },
      reading: {
        showExplanation: true, showChat: true, markdownHeadingDepth: 3, restoreLastSession: false, themedDocuments: false,
        filterFormula: true,
      },
      search: { enabled: false, order: ['bocha', 'tavily', 'brave', 'exa', 'deepseek'], maxResults: 5, keys: { bocha: '', tavily: '', brave: '', exa: '', deepseek: '' } },
    });
  });

  it('keeps a previously reassigned find chord and rejects new conflicts', async () => {
    const shortcuts = { search: 'Mod+F', translate: '' };
    expect(normalizeSettings({ shortcuts }).shortcuts).toEqual({ ...shortcuts, pdfFind: '' });
    expect((await put({ shortcuts })).status).toBe(400);
    expect((await put({ shortcuts: { ...shortcuts, pdfFind: 'Mod+Shift+F' } })).status).toBe(200);
  });

  it('stores only shortcut overrides, rejects collisions and invalid keys, and resets independently', async () => {
    const shortcuts = { open: 'Mod+Shift+P', translate: '', search: 'Mod+O' };
    expect((await put({ shortcuts })).status).toBe(200);
    await put({ hoverHints: false });
    for (const invalid of [null, [], { help: 'Mod+/' }, { search: 'Mod+N' }, { search: 'Mod+V' }, { search: 'Enter' },
      { open: 'Mod+Shift+J', translate: 'Mod+Shift+J' }, { quote: 123 }, { settings: 'Ctrl+K' }]) {
      expect((await put({ shortcuts: invalid })).status).toBe(400);
      expect(normalizeSettings({ shortcuts: invalid }).shortcuts).toEqual({});
    }
    expect(server.settings.get().shortcuts).toEqual(shortcuts);
    expect((await put({ shortcuts: {} })).status).toBe(200);
    expect(server.settings.get()).toMatchObject({ hoverHints: false, shortcuts: {} });
  });

  it('persists all five text sizes and hundredths without rounding or accepting invalid values', async () => {
    expect(normalizeSettings({}).uiFontSize).toBe(14);
    for (const uiFontSize of [12, 13, 14, 15, 16, 12.01, 15.99, 14.37]) {
      expect((await put({ uiFontSize })).status).toBe(200);
      expect(server.settings.get().uiFontSize).toBe(uiFontSize);
    }
    await put({ hoverHints: false });
    for (const uiFontSize of [11.99, 16.01, 14.371, '14.37', null]) {
      expect((await put({ uiFontSize })).status).toBe(400);
      expect(normalizeSettings({ uiFontSize }).uiFontSize).toBe(14);
    }
    expect(server.settings.get()).toMatchObject({ uiFontSize: 14.37, hoverHints: false });
  });

  it('defaults legacy profiles to hover hints and preserves explicit opt-out across unrelated updates', async () => {
    expect(normalizeSettings({ language: 'en' }).hoverHints).toBe(true);
    expect((await put({ hoverHints: false })).status).toBe(200);
    expect((await put({ theme: 'nord' })).status).toBe(200);
    expect((await put({ hoverHints: 'true' })).status).toBe(400);
    expect(server.settings.get().hoverHints).toBe(false);
    expect((await put({ hoverHints: true })).status).toBe(200);
    expect(server.settings.get().hoverHints).toBe(true);
  });

  it('returns the API key as-is and merges models/features/capabilities patches', async () => {
    const patched = await put({
      models: [
        row({ name: '主模型', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'secret-key', model: 'main-model' }),
        row({ id: 'fast', name: '快速', baseUrl: 'http://127.0.0.1:8/v1', apiKey: 'fast-key', model: 'fast-model', toolCalls: false }),
      ],
      features: { question: 'fast', memoryExtract: 'fast', memoryConsolidate: 'fast' },
      capabilities: { contextCompaction: false, memory: false, personalization: false },
    });
    expect(patched.status).toBe(200);
    const body = await patched.json() as SettingsResponse;
    expect(body.settings.models).toHaveLength(2);
    expect(body.settings.models[0]).toMatchObject({ id: 'default', name: '主模型', apiKey: 'secret-key', model: 'main-model' });
    expect(body.settings.models[1]).toMatchObject({ id: 'fast', toolCalls: false, imageInput: true });
    expect(body.settings.features).toEqual({
      explain: 'default', question: 'fast', compaction: 'default',
      memoryExtract: 'fast', memoryConsolidate: 'fast', translate: 'default',
    });
    expect(body.settings.capabilities).toEqual({ contextCompaction: false, memory: false, personalization: false });

    const reloaded = await (await server.app.request('/api/settings')).json() as SettingsResponse;
    expect(reloaded.settings).toEqual(body.settings);
  });

  it('falls feature references back to the default row after a model row is removed', async () => {
    expect((await put({
      models: [row(), row({ id: 'fast', model: 'fast-model', baseUrl: 'http://127.0.0.1:8/v1' })],
      features: { question: 'fast', explain: 'fast' },
    })).status).toBe(200);
    expect((await (await server.app.request('/api/settings')).json() as SettingsResponse).settings.features)
      .toEqual({
        explain: 'fast', question: 'fast', compaction: 'default',
        memoryExtract: 'default', memoryConsolidate: 'default', translate: 'default',
      });

    const replaced = await put({ models: [row()] });
    expect(replaced.status).toBe(200);
    expect((await replaced.json() as SettingsResponse).settings.features)
      .toEqual({
        explain: 'default', question: 'default', compaction: 'default',
        memoryExtract: 'default', memoryConsolidate: 'default', translate: 'default',
      });
  });

  it('validates the model list and row fields', async () => {
    const cases: unknown[] = [
      { models: [] },
      { models: Array.from({ length: 21 }, (_value, index) => row({ id: index === 0 ? 'default' : `row-${index}` })) },
      { models: [row({ id: 'other' })] },
      { models: [row(), row({ id: 'default' })] },
      { models: [row({ name: 'x'.repeat(41) })] },
      { models: [row({ contextWindowTokens: 100 })] },
      { models: [{ ...row(), reasoningEffort: 'max' }] },
      { models: [{ ...row(), imageInput: 'yes' }] },
      { models: [{ ...row(), toolCalls: 1 }] },
      { models: [row()], features: { question: 'missing' } },
      { features: { memoryExtract: '' } },
      { features: { translate: '' } },
      { capabilities: { memory: 'yes' } },
      { capabilities: { personalization: 1 } },
      { capabilities: { imageInput: false } },
      { unknown: true },
    ];
    for (const invalid of cases) {
      const response = await put(invalid);
      expect(response.status).toBe(400);
      expect((await response.json() as { error: string }).error).toBeTruthy();
    }
    const current = await (await server.app.request('/api/settings')).json() as SettingsResponse;
    expect(current.settings.models).toEqual([row()]);
  });

  it('stores the chat settings within their ranges; the frontend uses the same limits and defaults', async () => {
    expect(FRONTEND_CHAT_LIMITS).toEqual(CHAT_LIMITS);
    expect(FRONTEND_CHAT_DEFAULTS).toEqual(DEFAULT_CHAT_SETTINGS);
    const patched = await put({ chat: { pagesBefore: 0, pagesAfter: 20, maxScreenshots: 10 } });
    expect(patched.status).toBe(200);
    const stored = { pagesBefore: 0, pagesAfter: 20, imagesBefore: 0, imagesAfter: 0, maxScreenshots: 10, maxQuotes: 4, maxAgentRounds: 2 };
    expect((await patched.json() as SettingsResponse).settings.chat).toEqual(stored);

    for (const chat of [
      { pagesBefore: -1 }, { pagesAfter: 21 }, { maxScreenshots: 0 }, { maxScreenshots: 11 },
      { maxQuotes: 21 }, { maxQuotes: 2.5 }, { maxQuotes: '3' }, { other: 1 },
      { maxAgentRounds: 0 }, { maxAgentRounds: 11 }, { maxAgentRounds: 1.5 }, { maxAgentRounds: '2' },
    ]) {
      expect((await put({ chat })).status).toBe(400);
    }
    expect(await (await put({ chat: { maxScreenshots: 11 } })).json()).toMatchObject({
      error: '设置无效：chat.maxScreenshots：每个问题的截图上限必须是 1 到 10 之间的整数。',
    });
    expect(server.settings.get().chat).toEqual(stored);
  });

  it('repairs stored chat settings that are missing or out of range with the defaults', () => {
    expect(normalizeSettings({}).chat).toEqual(DEFAULT_CHAT_SETTINGS);
    expect(normalizeSettings({ chat: { pagesBefore: 50, pagesAfter: 3, maxScreenshots: 'x', maxQuotes: 20 } }).chat)
      .toEqual({ pagesBefore: 5, pagesAfter: 3, imagesBefore: 0, imagesAfter: 0, maxScreenshots: 3, maxQuotes: 20, maxAgentRounds: 2 });
    expect(normalizeSettings({ chat: { maxAgentRounds: 0 } }).chat.maxAgentRounds).toBe(2);
  });

  it('clamps image ranges to merged text ranges and clamps again when text ranges shrink', async () => {
    expect(normalizeSettings({ chat: { imagesBefore: 999, imagesAfter: 9, pagesBefore: 2, pagesAfter: 3 } }).chat)
      .toMatchObject({ imagesBefore: 2, imagesAfter: 3 });
    expect((await put({ chat: { imagesBefore: 999, imagesAfter: 999 } })).status).toBe(200);
    expect(server.settings.get().chat).toMatchObject({ imagesBefore: 5, imagesAfter: 5 });
    expect((await put({ chat: { pagesBefore: 1, pagesAfter: 0 } })).status).toBe(200);
    expect(server.settings.get().chat).toMatchObject({ imagesBefore: 1, imagesAfter: 0 });
    for (const value of [-1, 1.5, '2']) {
      expect((await put({ chat: { imagesBefore: value } })).status).toBe(400);
      expect((await put({ chat: { imagesAfter: value } })).status).toBe(400);
    }
  });

  it('stores the reading settings; the frontend uses the same defaults and heading range', async () => {
    expect(FRONTEND_READING_DEFAULTS).toEqual(DEFAULT_READING_SETTINGS);
    expect(FRONTEND_HEADING_DEPTH).toEqual(MARKDOWN_HEADING_DEPTH);
    expect(server.settings.get().reading).toEqual({
      showExplanation: true, showChat: true, markdownHeadingDepth: 3, restoreLastSession: false, themedDocuments: false,
      filterFormula: true,
    });
    const patched = await put({ reading: { showChat: false, markdownHeadingDepth: 1, restoreLastSession: true, themedDocuments: true, filterFormula: false } });
    expect(patched.status).toBe(200);
    const stored = {
      showExplanation: true, showChat: false, markdownHeadingDepth: 1, restoreLastSession: true, themedDocuments: true,
      filterFormula: false,
    };
    expect((await patched.json() as SettingsResponse).settings.reading).toEqual(stored);

    for (const reading of [
      { markdownHeadingDepth: 0 }, { markdownHeadingDepth: 7 }, { markdownHeadingDepth: 2.5 }, { showChat: 'no' },
      { restoreLastSession: 1 }, { themedDocuments: 'yes' }, { filterFormula: 'yes' }, { other: true },
    ]) {
      expect((await put({ reading })).status).toBe(400);
    }
    expect(server.settings.get().reading).toEqual(stored);
    expect(normalizeSettings({ reading: { markdownHeadingDepth: 9, showExplanation: false, restoreLastSession: 'yes', themedDocuments: 1 } }).reading)
      .toEqual({
        showExplanation: false, showChat: true, markdownHeadingDepth: 3, restoreLastSession: false, themedDocuments: false,
        filterFormula: true,
      });
    // Missing values default on; an explicit user opt-out survives unrelated settings changes.
    expect(normalizeSettings({ reading: { filterFormula: false } }).reading.filterFormula).toBe(false);
    expect(normalizeSettings({ reading: { filterFormula: 1 } }).reading.filterFormula).toBe(true);
    expect((await put({ theme: 'nord' })).status).toBe(200);
    expect(server.settings.get().reading.filterFormula).toBe(false);
  });

  it('stores the search settings: one key per service and a fallback order; the frontend uses the same defaults', async () => {
    expect(FRONTEND_SEARCH_DEFAULTS).toEqual(DEFAULT_SEARCH_SETTINGS);
    expect(FRONTEND_SEARCH_PROVIDERS).toEqual([...SEARCH_PROVIDERS]);
    expect(FRONTEND_SEARCH_RANGE).toEqual(SEARCH_MAX_RESULTS);
    const order = ['deepseek', 'tavily', 'bocha', 'exa', 'brave'];
    const patched = await put({ search: { enabled: true, order, keys: { tavily: 'tvly-1' } } });
    expect(patched.status).toBe(200);
    const stored = {
      enabled: true, order, maxResults: 5,
      keys: { bocha: '', tavily: 'tvly-1', brave: '', exa: '', deepseek: '' },
    };
    expect((await patched.json() as SettingsResponse).settings.search).toEqual(stored);

    // Keys merge per service: patching one leaves the others.
    const merged = { ...stored, maxResults: 8, keys: { ...stored.keys, exa: 'exa-1' } };
    expect((await (await put({ search: { maxResults: 8, keys: { exa: 'exa-1' } } })).json() as SettingsResponse).settings.search)
      .toEqual(merged);

    for (const search of [
      { order: ['bocha', 'tavily', 'brave', 'exa'] }, { order: ['bocha', 'bocha', 'brave', 'exa', 'deepseek'] },
      { order: ['bocha', 'tavily', 'brave', 'exa', 'google'] }, { provider: 'tavily' },
      { maxResults: 0 }, { maxResults: 11 }, { maxResults: 2.5 }, { enabled: 'yes' },
      { keys: { google: 'k' } }, { keys: { bocha: 1 } }, { other: true },
    ]) {
      expect((await put({ search })).status).toBe(400);
    }
    expect(server.settings.get().search).toEqual(merged);
    // A stored order loses unknown and repeated services and gets the missing ones appended.
    expect(normalizeSettings({ search: { enabled: 1, order: ['exa', 'google', 'exa', 'brave'], maxResults: 99, keys: { brave: 'b', bocha: 5, google: 'x' } } }).search)
      .toEqual({ enabled: false, order: ['exa', 'brave', 'bocha', 'tavily', 'deepseek'], maxResults: 5, keys: { bocha: '', tavily: '', brave: 'b', exa: '', deepseek: '' } });
  });

  it('defaults every feature to the default model row', () => {
    const settings = server.settings.get();
    expect(Object.keys(settings.features).sort()).toEqual([...MODEL_FEATURES].sort());
    expect(Object.values(settings.features)).toEqual(MODEL_FEATURES.map(() => 'default'));
    for (const feature of MODEL_FEATURES) expect(server.settings.resolve(feature)).toBeNull();
  });

  it('falls back to the default row while the selected row is incomplete', () => {
    server.settings.patch({
      models: [
        row({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'main-key', model: 'main-model' }),
        row({ id: 'fast', name: '快速' }),
      ],
      features: { question: 'fast' },
    });
    expect(server.settings.resolve('question')).toMatchObject({ feature: 'question', configId: 'default', modelId: 'main-model' });
    expect(server.settings.resolve('translate')).toMatchObject({ configId: 'default', modelId: 'main-model' });
  });

  it('uses the selected row when it is complete and the default row once it is removed', () => {
    server.settings.patch({
      models: [
        row({ baseUrl: 'http://127.0.0.1:1/v1', model: 'main-model' }),
        row({ id: 'fast', baseUrl: 'http://127.0.0.1:2/v1', model: 'fast-model' }),
      ],
      features: { question: 'fast' },
    });
    expect(server.settings.resolve('question')).toMatchObject({ configId: 'fast', modelId: 'fast-model' });

    server.settings.patch({ models: [row({ baseUrl: 'http://127.0.0.1:1/v1', model: 'main-model' })] });
    expect(server.settings.get().features.question).toBe('default');
    expect(server.settings.resolve('question')).toMatchObject({ configId: 'default', modelId: 'main-model' });
  });

  it('returns null only while the default row itself has no endpoint', () => {
    server.settings.patch({
      models: [row(), row({ id: 'fast', name: '快速' })],
      features: { translate: 'fast' },
    });
    expect(server.settings.resolve('translate')).toBeNull();

    server.settings.patch({ models: [row({ baseUrl: 'http://127.0.0.1:1/v1', model: 'main-model' })] });
    expect(server.settings.resolve('translate')).toMatchObject({ configId: 'default', modelId: 'main-model' });
  });

  it.each([
    { model: 'user-model', apiKey: '', expectedModel: 'user-model', expectedKey: 'env-key' },
    { model: '', apiKey: 'user-key', expectedModel: 'env-model', expectedKey: 'user-key' },
    { model: 'user-model', apiKey: 'user-key', expectedModel: 'user-model', expectedKey: 'user-key' },
  ])('only fills empty model fields when seeding $model / $apiKey', ({ model, apiKey, expectedModel, expectedKey }) => {
    server.settings.patch({ models: [row({ model, apiKey })] });
    server.settings.seedFromEnvironment({
      DECKRUSH_MODEL_BASE_URL: ' http://127.0.0.1:1234/v1 ', DECKRUSH_MODEL_ID: ' env-model ', DECKRUSH_MODEL_API_KEY: ' env-key ',
    });
    expect(server.settings.get().models[0]).toEqual(row({
      baseUrl: 'http://127.0.0.1:1234/v1', model: expectedModel, apiKey: expectedKey,
    }));
  });

  it('does not fill even empty fields once the user has chosen a model endpoint', () => {
    const configured = row({ baseUrl: 'http://127.0.0.1:1234/v1' });
    server.settings.patch({ models: [configured] });
    server.settings.seedFromEnvironment({ DECKRUSH_MODEL_ID: 'env-model', DECKRUSH_MODEL_API_KEY: 'env-key' });
    expect(server.settings.get().models).toEqual([configured]);
  });

  it('seeds the default row from the environment only while its base URL is empty', () => {
    server.settings.patch({
      models: [
        row(),
        row({ id: 'other', baseUrl: 'http://other/v1', apiKey: 'other-key', model: 'other-model' }),
      ],
    });
    server.settings.seedFromEnvironment({
      DECKRUSH_MODEL_BASE_URL: 'http://127.0.0.1:1234/v1',
      DECKRUSH_MODEL_API_KEY: 'env-key',
      DECKRUSH_MODEL_ID: 'env-model',
    } as NodeJS.ProcessEnv);
    const settings = server.settings.get();
    expect(settings.models[0]).toMatchObject({
      id: 'default', baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'env-key', model: 'env-model',
    });
    expect(settings.models[1]).toMatchObject({
      id: 'other', baseUrl: 'http://other/v1', apiKey: 'other-key', model: 'other-model',
    });

    server.settings.seedFromEnvironment({ DECKRUSH_MODEL_BASE_URL: 'http://changed/v1' } as NodeJS.ProcessEnv);
    expect(server.settings.get().models[0].baseUrl).toBe('http://127.0.0.1:1234/v1');
  });
});
