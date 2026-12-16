// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { checkForUpdate, isNewer, parseVersion, type Fetch } from '@/main/update';

const released = (tag: unknown, status = 200): Fetch =>
  vi.fn(async () => new Response(JSON.stringify({ tag_name: tag }), { status }));

describe('startup update check', () => {
  it('reports a higher release with its release page and asks GitHub for the latest release only', async () => {
    const fetch = released('v0.2.0');
    expect(await checkForUpdate(fetch, '0.1.1')).toEqual({ version: '0.2.0', url: 'https://github.com/EduNovaTeam/AceLearn/releases/tag/v0.2.0' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://api.github.com/repos/EduNovaTeam/AceLearn/releases/latest');
    expect(new Headers(init.headers).get('User-Agent')).toBe('AceLearn/0.1.1');
    expect(init.credentials).toBe('omit');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('compares versions numerically, not as text', async () => {
    expect(await checkForUpdate(released('v0.1.10'), '0.1.9')).toMatchObject({ version: '0.1.10' });
    expect(await checkForUpdate(released('v1.0.0'), '0.9.9')).toMatchObject({ version: '1.0.0' });
    expect(isNewer([0, 1, 9], [0, 1, 10])).toBe(false);
  });

  it('stays quiet for the same or an older release and for tags that are not vX.Y.Z', async () => {
    for (const tag of ['v0.1.1', 'v0.1.0', '0.0.9', 'v0.2.0-beta.1', 'latest', '', null, 3]) {
      expect(await checkForUpdate(released(tag), '0.1.1')).toBeNull();
    }
  });

  it('stays quiet when the request fails, times out or the answer is not JSON', async () => {
    expect(await checkForUpdate(released('v9.0.0', 404), '0.1.1')).toBeNull();
    expect(await checkForUpdate(released('v9.0.0', 403), '0.1.1')).toBeNull();
    expect(await checkForUpdate(vi.fn(async () => { throw new TypeError('network down'); }), '0.1.1')).toBeNull();
    expect(await checkForUpdate(vi.fn(async () => { throw new DOMException('timed out', 'TimeoutError'); }), '0.1.1')).toBeNull();
    expect(await checkForUpdate(vi.fn(async () => new Response('<html>', { status: 200 })), '0.1.1')).toBeNull();
  });

  it('does not ask at all when the running version cannot be parsed', async () => {
    const fetch = released('v9.0.0');
    expect(await checkForUpdate(fetch, '0.1.1-dev')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(parseVersion(' v1.2.3 ')).toEqual([1, 2, 3]);
  });
});
