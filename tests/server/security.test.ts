// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { createTestServer, type TestServer } from './helpers';

let server: TestServer | undefined;
afterEach(() => { server?.cleanup(); server = undefined; });

async function settingsPut(target: TestServer, headers: Record<string, string>): Promise<Response> {
  return target.app.request('http://127.0.0.1:3999/api/settings', {
    method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ theme: 'nord' }),
  });
}

describe('local-only security', () => {
  it('rejects foreign Host headers (DNS rebinding)', async () => {
    server = createTestServer();
    expect((await server.app.request('/api/settings', { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await server.app.request('/api/settings', { headers: { host: '192.168.1.2:3999' } })).status).toBe(403);
    expect((await server.app.request('/api/settings', { headers: { host: '127.0.0.1:3999' } })).status).toBe(200);
  });

  it('checks the listening port when it is known', async () => {
    server = createTestServer();
    server.context.port = 3999;
    expect((await server.app.request('http://127.0.0.1:3999/api/settings')).status).toBe(200);
    expect((await server.app.request('/api/settings', { headers: { host: '127.0.0.1:4000' } })).status).toBe(403);
  });

  it('accepts both forms of the default HTTP port only when listening on port 80', async () => {
    const local = createTestServer();
    server = local;
    const write = (host: string, origin = 'http://127.0.0.1') => local.app.request('http://127.0.0.1:80/api/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json', host, origin },
      body: JSON.stringify({ theme: 'nord' }),
    });
    local.context.port = 80;
    expect((await write('127.0.0.1')).status).toBe(200);
    expect((await write('127.0.0.1:80')).status).toBe(200);
    expect((await write('127.0.0.1', 'http://127.0.0.1:80')).status).toBe(200);
    expect((await write('127.0.0.1', 'http://127.0.0.1:81')).status).toBe(403);
    expect((await write('127.0.0.1', 'http://other.example:80')).status).toBe(403);
    expect((await write('127.0.0.1:81')).status).toBe(403);
    local.context.port = 3999;
    expect((await write('127.0.0.1')).status).toBe(403);
  });

  it('rejects cross-site and unauthorized Origins on mutating requests', async () => {
    server = createTestServer();
    expect((await settingsPut(server, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await settingsPut(server, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await settingsPut(server, { origin: 'null' })).status).toBe(403);
    // 本地同源写请求放行（随后由业务校验决定状态码）。
    expect((await settingsPut(server, { origin: 'http://127.0.0.1:3999' })).status).toBe(200);
    // 读请求不校验 Origin。
    expect((await server.app.request('/api/settings', { headers: { origin: 'https://evil.example' } })).status).toBe(200);
  });

  it('accepts explicitly allowed origins', async () => {
    server = createTestServer({ allowedOrigins: ['http://127.0.0.1:5180'] });
    expect((await settingsPut(server, { origin: 'http://127.0.0.1:5180' })).status).toBe(200);
  });
});
