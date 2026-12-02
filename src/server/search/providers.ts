/**
 * 联网搜索适配器：博查、Tavily、Brave、Exa、DeepSeek 各一个，统一成同一种结果。
 * 每次搜索只发一个 HTTPS 请求，内容只有模型写的查询词和用户在「设置 → 搜索」里填的 API Key；
 * 不抓取网页正文、不重试，超时或出错时由调用方把原因交给模型。
 */
import type { SearchProviderId } from '@/lib/settings';

export interface SearchHit {
  title: string;
  url: string;
  /** 与查询相关的摘要，最长 SNIPPET_LIMIT 个字符。 */
  snippet: string;
  /** 服务给出的发布时间；未知时省略。 */
  date?: string;
  site?: string;
}

export interface SearchRequest {
  query: string;
  maxResults: number;
  apiKey: string;
  signal?: AbortSignal;
}

/** 可以原样告诉模型和用户的搜索失败原因。 */
export class SearchError extends Error {}

const TIMEOUT_MS = 15_000;
const SNIPPET_LIMIT = 800;
/** DeepSeek 的搜索词上限；其它服务更宽，统一按它截断。 */
const QUERY_LIMIT = 128;

type Json = Record<string, unknown>;

const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const clean = (value: unknown): string => (typeof value === 'string' ? value.split(/\s+/).filter(Boolean).join(' ') : '');
/** 第一个非空的文字。 */
const first = (...values: unknown[]): string => values.map(value => clean(value)).find(Boolean) ?? '';

function isWebAddress(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function hit(title: unknown, url: unknown, snippet: string, date: unknown, site: unknown): SearchHit | null {
  const address = clean(url);
  if (!isWebAddress(address)) return null;
  const published = clean(date);
  const source = clean(site);
  return {
    title: clean(title) || address,
    url: address,
    snippet: Array.from(snippet).slice(0, SNIPPET_LIMIT).join(''),
    ...(published ? { date: published } : {}),
    ...(source ? { site: source } : {}),
  };
}

const hits = (rows: unknown[], build: (row: Json) => SearchHit | null): SearchHit[] =>
  rows.map(row => build(record(row))).filter((item): item is SearchHit => item !== null);

function describeStatus(status: number): string {
  if (status === 401 || status === 403 || status === 422) return `搜索服务拒绝了 API Key（${status}），请在「设置 → 搜索」检查。`;
  if (status === 402) return '搜索服务账号余额不足。';
  if (status === 429 || status === 432 || status === 433) return '搜索请求过于频繁，或额度已用完。';
  return `搜索服务返回错误（${status}）。`;
}

async function send(url: string, init: RequestInit, signal: AbortSignal | undefined): Promise<Json> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw new SearchError(timeout.aborted ? '搜索请求超时。' : '无法连接搜索服务，请检查网络。');
  }
  if (!response.ok) {
    void response.body?.cancel();
    throw new SearchError(describeStatus(response.status));
  }
  try {
    return record(await response.json());
  } catch {
    throw new SearchError('搜索服务返回了无法解析的内容。');
  }
}

const post = (headers: Record<string, string>, body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
  body: JSON.stringify(body),
});
const bearer = (apiKey: string): Record<string, string> => ({ authorization: `Bearer ${apiKey}` });

type Adapter = (request: SearchRequest) => Promise<SearchHit[]>;

const ADAPTERS: Record<SearchProviderId, Adapter> = {
  /** 博查 Web Search：响应在 data 下（兼容直接放在顶层）；code 不是 200 表示业务失败。 */
  async bocha({ query, maxResults, apiKey, signal }) {
    const body = await send('https://api.bocha.cn/v1/web-search', post(bearer(apiKey), { query, count: maxResults, summary: true }), signal);
    const code = body['code'];
    if (typeof code === 'number' && code !== 200) throw new SearchError(describeStatus(code));
    const pages = record(record(body['data'] ?? body)['webPages']);
    return hits(list(pages['value']), row => hit(row['name'], row['url'], first(row['summary'], row['snippet']), row['datePublished'], row['siteName']));
  },

  async tavily({ query, maxResults, apiKey, signal }) {
    const body = await send('https://api.tavily.com/search', post(bearer(apiKey), { query, max_results: maxResults, search_depth: 'basic' }), signal);
    return hits(list(body['results']), row => hit(row['title'], row['url'], first(row['content']), row['published_date'], undefined));
  },

  async brave({ query, maxResults, apiKey, signal }) {
    const params = new URLSearchParams({ q: query, count: String(maxResults), text_decorations: 'false' });
    // 中文查询按默认的美国英文区域检索会偏差很大：含汉字时按简体中文、中国区检索。
    if (/[\u3400-\u9fff]/.test(query)) {
      params.set('search_lang', 'zh-hans');
      params.set('country', 'CN');
    }
    const body = await send(`https://api.search.brave.com/res/v1/web/search?${params.toString()}`,
      { method: 'GET', headers: { accept: 'application/json', 'x-subscription-token': apiKey } }, signal);
    return hits(list(record(body['web'])['results']), row =>
      hit(row['title'], row['url'], first(row['description']), row['page_age'], record(row['meta_url'])['hostname']));
  },

  async exa({ query, maxResults, apiKey, signal }) {
    const body = await send('https://api.exa.ai/search', post({ 'x-api-key': apiKey }, {
      query, numResults: maxResults, contents: { highlights: { maxCharacters: SNIPPET_LIMIT } },
    }), signal);
    return hits(list(body['results']), row => hit(row['title'], row['url'],
      first(list(row['highlights']).map(value => clean(value)).filter(Boolean).join(' … '), row['summary'], row['text']),
      row['publishedDate'], undefined));
  },

  async deepseek({ query, maxResults, apiKey, signal }) {
    const body = await send('https://api.deepseek.com/v1/tools/search', post(bearer(apiKey), { query, count: maxResults, need_content: false }), signal);
    return hits(list(body['results']), row => hit(row['title'], row['url'], first(row['summary'], row['snippet']), row['date'], row['site_name']));
  },
};

/** 用选定的服务搜索：搜索词按 128 字符截断，没有 API Key 时不发请求。 */
export async function webSearch(provider: SearchProviderId, request: SearchRequest): Promise<SearchHit[]> {
  const query = Array.from(clean(request.query)).slice(0, QUERY_LIMIT).join('');
  if (!query) throw new SearchError('搜索词为空。');
  const apiKey = request.apiKey.trim();
  if (!apiKey) throw new SearchError('尚未填写这项搜索服务的 API Key。');
  return (await ADAPTERS[provider]({ ...request, query, apiKey })).slice(0, request.maxResults);
}
