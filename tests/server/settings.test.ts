// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestServer, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => server.cleanup());

async function put(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return server.app.request('/api/settings', {
    method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}

interface SettingsResponse {
  ok: boolean;
  settings: {
    theme: string;
    language: string;
    model: {
      baseUrl: string; apiKeySet: boolean; model: string; contextWindowTokens: number; reasoningEffort: string;
      features: Record<string, string>;
    };
    capabilities: Record<string, unknown>;
  };
}

describe('app settings', () => {
  it('returns defaults without ever exposing the API key', async () => {
    const response = await server.app.request('/api/settings');
    expect(response.status).toBe(200);
    const body = await response.json() as SettingsResponse;
    expect(body.ok).toBe(true);
    expect(body.settings).toEqual({
      theme: 'rose-pine-dawn',
      language: 'auto',
      model: {
        baseUrl: '', apiKeySet: false, model: '', contextWindowTokens: 131072, reasoningEffort: 'none',
        features: { explain: '', question: '', compaction: '' },
      },
      capabilities: { imageInput: true, toolCalls: true, contextCompaction: true },
    });
  });

  it('merges nested patches and reports apiKeySet without the key', async () => {
    expect((await put({ theme: 'nord', model: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'secret', model: 'test-model' } })).status).toBe(200);
    const patched = await put({ capabilities: { imageInput: false }, model: { features: { explain: 'explain-model' } } });
    expect(patched.status).toBe(200);
    const body = await patched.json() as SettingsResponse;
    expect(body.settings.theme).toBe('nord');
    expect(body.settings.model).toMatchObject({
      baseUrl: 'http://127.0.0.1:9/v1', apiKeySet: true, model: 'test-model',
      features: { explain: 'explain-model', question: '', compaction: '' },
    });
    expect(body.settings.capabilities).toEqual({ imageInput: false, toolCalls: true, contextCompaction: true });
    expect(Object.hasOwn(body.settings.model, 'apiKey')).toBe(false);
    expect(JSON.stringify(body.settings)).not.toContain('secret');

    const cleared = await put({ model: { apiKey: '' } });
    expect((await cleared.json() as SettingsResponse).settings.model.apiKeySet).toBe(false);
  });

  it('rejects invalid input with a 400', async () => {
    for (const invalid of [
      { contextWindowTokens: 100 },
      { language: 'fr' },
      { model: { contextWindowTokens: 100 } },
      { model: { reasoningEffort: 'max' } },
      { model: { baseUrl: 'ftp://example.com' } },
      { capabilities: { imageInput: 'yes' } },
      { unknown: true },
    ]) {
      expect((await put(invalid)).status).toBe(400);
    }
    const body = await (await server.app.request('/api/settings')).json() as SettingsResponse;
    expect(body.settings.theme).toBe('rose-pine-dawn');
  });

  it('seeds model settings from the environment only when no base URL is stored', () => {
    server.settings.seedFromEnvironment({
      DECKRUSH_MODEL_BASE_URL: 'http://127.0.0.1:1234/v1',
      DECKRUSH_MODEL_API_KEY: 'env-key',
      DECKRUSH_MODEL_ID: 'env-model',
    } as NodeJS.ProcessEnv);
    expect(server.settings.get().model).toMatchObject({ baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'env-key', model: 'env-model' });

    server.settings.seedFromEnvironment({ DECKRUSH_MODEL_BASE_URL: 'http://other/v1' } as NodeJS.ProcessEnv);
    expect(server.settings.get().model.baseUrl).toBe('http://127.0.0.1:1234/v1');
  });
});
