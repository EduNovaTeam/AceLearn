// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SearchProviderId } from '@/lib/settings';
import { DEFAULT_SEARCH_SETTINGS, type SearchSettings } from '@/lib/settings';
import { createWebSearchTool, searchProviders } from '@/server/chat/web-search';
import { SearchError, webSearch } from '@/server/search/providers';
import { moveProvider } from '../../frontend/src/lib/learning/search-settings.js';

interface Sent { url: string; method: string; headers: Record<string, string>; body: { query?: string } | undefined }

/** Replaces fetch with one canned JSON response and records what was sent. */
function respond(status: number, body: unknown): Sent[] {
  const sent: Sent[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    sent.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
  return sent;
}

afterEach(() => vi.restoreAllMocks());

const search = (provider: SearchProviderId, query = '牛顿第二定律') => webSearch(provider, { query, maxResults: 3, apiKey: ' key-1 ' });

describe('web search providers', () => {
  it('Bocha: POSTs with a bearer key and maps data.webPages.value, preferring the long summary', async () => {
    const sent = respond(200, {
      code: 200,
      data: { webPages: { value: [
        { name: '牛顿定律', url: 'https://a.example/1', snippet: '短', summary: '长摘要', siteName: '甲站', datePublished: '2024-07-22T00:00:00+08:00' },
        { name: '无效链接', url: 'javascript:alert(1)', snippet: 'x' },
      ] } },
    });
    expect(await search('bocha')).toEqual([
      { title: '牛顿定律', url: 'https://a.example/1', snippet: '长摘要', date: '2024-07-22T00:00:00+08:00', site: '甲站' },
    ]);
    expect(sent).toEqual([{
      url: 'https://api.bocha.cn/v1/web-search', method: 'POST',
      headers: expect.objectContaining({ authorization: 'Bearer key-1', 'content-type': 'application/json' }),
      body: { query: '牛顿第二定律', count: 3, summary: true },
    }]);
  });

  it('Bocha: a business error code in a 200 body is a search error', async () => {
    respond(200, { code: 401, msg: 'invalid key' });
    await expect(search('bocha')).rejects.toThrow('拒绝了 API Key');
  });

  it('Tavily: POSTs max_results and maps results', async () => {
    const sent = respond(200, { results: [{ title: 'T', url: 'https://t.example', content: '内容  多空格', published_date: 'Tue, 11 Mar 2025' }] });
    expect(await search('tavily')).toEqual([{ title: 'T', url: 'https://t.example', snippet: '内容 多空格', date: 'Tue, 11 Mar 2025' }]);
    expect(sent[0]).toMatchObject({
      url: 'https://api.tavily.com/search', headers: { authorization: 'Bearer key-1' },
      body: { query: '牛顿第二定律', max_results: 3, search_depth: 'basic' },
    });
  });

  it('Brave: GETs with the subscription token and searches Chinese queries in Simplified Chinese', async () => {
    const sent = respond(200, { web: { results: [{ title: 'B', url: 'https://b.example', description: '描述', page_age: '2025-01-01', meta_url: { hostname: 'b.example' } }] } });
    expect(await search('brave')).toEqual([{ title: 'B', url: 'https://b.example', snippet: '描述', date: '2025-01-01', site: 'b.example' }]);
    const url = new URL(sent[0].url);
    expect(url.origin + url.pathname).toBe('https://api.search.brave.com/res/v1/web/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: '牛顿第二定律', count: '3', text_decorations: 'false', search_lang: 'zh-hans', country: 'CN' });
    expect(sent[0]).toMatchObject({ method: 'GET', headers: { 'x-subscription-token': 'key-1' } });

    vi.restoreAllMocks();
    const english = respond(200, { web: { results: [] } });
    await search('brave', 'newton second law');
    expect(new URL(english[0].url).searchParams.has('search_lang')).toBe(false);
  });

  it('Exa: POSTs with x-api-key and joins highlights', async () => {
    const sent = respond(200, { results: [{ title: 'E', url: 'https://e.example', highlights: ['一', '二'], publishedDate: '2025-02-01T00:00:00.000Z' }] });
    expect(await search('exa')).toEqual([{ title: 'E', url: 'https://e.example', snippet: '一 … 二', date: '2025-02-01T00:00:00.000Z' }]);
    expect(sent[0]).toMatchObject({
      url: 'https://api.exa.ai/search', headers: { 'x-api-key': 'key-1' },
      body: { query: '牛顿第二定律', numResults: 3, contents: { highlights: { maxCharacters: 800 } } },
    });
  });

  it('DeepSeek: POSTs count without page content and maps summary, date and site', async () => {
    const sent = respond(200, { results: [{ title: 'D', url: 'https://d.example', snippet: '短', summary: '长', date: '2026-06-01T00:00:00+00:00', site_name: '丁站' }] });
    expect(await search('deepseek')).toEqual([{ title: 'D', url: 'https://d.example', snippet: '长', date: '2026-06-01T00:00:00+00:00', site: '丁站' }]);
    expect(sent[0]).toMatchObject({
      url: 'https://api.deepseek.com/v1/tools/search', headers: { authorization: 'Bearer key-1' },
      body: { query: '牛顿第二定律', count: 3, need_content: false },
    });
  });

  it('truncates the query to 128 characters, caps the results and never sends a request without a key', async () => {
    const many = Array.from({ length: 6 }, (_, index) => ({ title: `${index}`, url: `https://x.example/${index}`, content: '' }));
    const sent = respond(200, { results: many });
    expect(await search('tavily', `  ${'长'.repeat(200)}  `)).toHaveLength(3);
    expect(sent[0].body?.query).toBe('长'.repeat(128));

    await expect(webSearch('tavily', { query: 'x', maxResults: 3, apiKey: '  ' })).rejects.toThrow(SearchError);
    await expect(webSearch('tavily', { query: '   ', maxResults: 3, apiKey: 'k' })).rejects.toThrow('搜索词为空');
    expect(sent).toHaveLength(1);
  });

  it('turns HTTP failures, unreadable bodies and network errors into search errors', async () => {
    for (const [status, text] of [[401, '拒绝了 API Key'], [402, '余额不足'], [429, '过于频繁'], [500, '返回错误（500）']] as const) {
      vi.restoreAllMocks();
      respond(status, {});
      await expect(search('deepseek')).rejects.toThrow(text);
    }
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>', { status: 200 }));
    await expect(search('exa')).rejects.toThrow('无法解析');
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(search('exa')).rejects.toThrow('无法连接搜索服务');
  });
});

describe('web_search fallback order', () => {
  const settings = (order: SearchProviderId[], keys: Partial<SearchSettings['keys']>): SearchSettings => ({
    ...DEFAULT_SEARCH_SETTINGS, enabled: true, order, keys: { ...DEFAULT_SEARCH_SETTINGS.keys, ...keys },
  });
  const run = async (search: SearchSettings) => {
    const tool = createWebSearchTool(search, new AbortController().signal, 'zh');
    return tool.execute!({ query: '牛顿' }, { toolCallId: 'c1', messages: [], context: {} });
  };

  it('tries the services from top to bottom, skips those without a key and stops at the first that answers', async () => {
    const tried: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const host = new URL(String(input)).host;
      tried.push(host);
      if (host === 'api.exa.ai') return new Response('{}', { status: 429 });
      return Response.json({ results: [{ title: 'D', url: 'https://d.example', summary: '摘要' }] });
    });
    const search = settings(['exa', 'bocha', 'deepseek', 'tavily', 'brave'], { exa: 'e', deepseek: 'd', tavily: 't' });
    expect(searchProviders(search)).toEqual(['exa', 'deepseek', 'tavily']);
    expect(await run(search)).toMatchObject({ provider: 'deepseek', results: [{ title: 'D', url: 'https://d.example' }] });
    expect(tried).toEqual(['api.exa.ai', 'api.deepseek.com']);
  });

  it('reports every failure when no service answers', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }));
    const result = await run(settings(['tavily', 'bocha', 'brave', 'exa', 'deepseek'], { tavily: 't', brave: 'b' }));
    expect(result).toMatchObject({ results: [] });
    expect(result).toHaveProperty('error', expect.stringContaining('tavily：搜索服务拒绝了 API Key（401）'));
    expect(result).toHaveProperty('error', expect.stringContaining('brave：搜索服务拒绝了 API Key（401）'));
  });

  it('moves a service to a new position without losing or repeating any', () => {
    const order = ['bocha', 'tavily', 'brave', 'exa', 'deepseek'];
    expect(moveProvider(order, 'deepseek', 0)).toEqual(['deepseek', 'bocha', 'tavily', 'brave', 'exa']);
    expect(moveProvider(order, 'bocha', 4)).toEqual(['tavily', 'brave', 'exa', 'deepseek', 'bocha']);
    expect(moveProvider(order, 'brave', 9)).toEqual(['bocha', 'tavily', 'exa', 'deepseek', 'brave']);
  });
});
