/**
 * web_search 只读工具：按模型写的查询词联网搜索，返回标题、链接、发布时间和摘要。
 * 按「设置 → 搜索」的顺序从上到下，依次用填了 API Key 的服务搜索；一个服务出错（网络、密钥、额度、超时）就换下一个，
 * 某个服务正常返回（哪怕没有结果）即停止。全部失败时把每个服务的原因交还给模型，由它向用户说明。
 * 只有总开关开启、至少一个服务填了 API Key、本轮是提问且模型支持工具调用时才提供给模型。
 */
import { tool } from 'ai';
import { z } from 'zod';
import type { PromptLanguage } from '@/lib/ai/context';
import type { SearchProviderId, SearchSettings } from '@/lib/settings';
import { SearchError, webSearch, type SearchHit } from '@/server/search/providers';

export interface WebSearchResult {
  results: SearchHit[];
  /** 实际给出结果的服务。 */
  provider?: SearchProviderId;
  error?: string;
}

/** 按顺序排好、填了 API Key 的服务。 */
export function searchProviders(search: SearchSettings): SearchProviderId[] {
  return search.order.filter(provider => search.keys[provider].trim() !== '');
}

/** 联网搜索是否就绪：总开关开启，且至少一个服务已填 API Key。 */
export function searchAvailable(search: SearchSettings): boolean {
  return search.enabled && searchProviders(search).length > 0;
}

export function createWebSearchTool(search: SearchSettings, signal: AbortSignal, language: PromptLanguage) {
  const providers = searchProviders(search);
  return tool({
    description: language === 'en'
      ? 'Search the web (read-only) and return titles, links, dates and summaries. Use it for material outside the courseware, recent information, or to check a fact; do not search when the courseware and the conversation are enough. '
        + 'It may be called in the same round as read_pages, and its results are only available in this round, so answer directly afterwards. Keep the query short and specific and never include personal information. '
        + 'If it returns an error, tell the user the search failed and answer from what you already have.'
      : '联网搜索（只读）：返回网页的标题、链接、发布时间和摘要。需要课件之外的资料、最新信息或要核实事实时再用；课件和对话足以回答时不要搜索。'
        + '可以与 read_pages 在同一轮一并调用，搜索结果只在这一轮可用，之后必须直接作答；搜索词要短而具体，不要包含用户的个人信息。'
        + '返回错误时如实告诉用户搜索失败，并基于已有内容作答。',
    inputSchema: z.object({
      query: z.string().trim().min(1).max(128).describe('搜索词，简短而具体，不超过 128 个字符'),
    }),
    execute: async (input): Promise<WebSearchResult> => {
      const failures: string[] = [];
      for (const provider of providers) {
        try {
          const results = await webSearch(provider, { query: input.query, maxResults: search.maxResults, apiKey: search.keys[provider], signal });
          return { results, provider };
        } catch (cause) {
          if (signal.aborted) throw cause;
          if (!(cause instanceof SearchError)) console.warn('[SEARCH] unexpected failure:', cause instanceof Error ? cause.message : 'unknown');
          failures.push(`${provider}：${cause instanceof SearchError ? cause.message : '搜索失败。'}`);
        }
      }
      return { results: [], error: `所有搜索服务都失败了。${failures.join(' ')}` };
    },
  });
}
