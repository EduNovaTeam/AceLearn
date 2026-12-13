/**
 * read_pages 只读工具：读取引用页前后若干页的文字（不含引用页本身，范围是「设置 → 对话」的课件上下文范围），
 * 每页按 UTF-8 字节 / 3 估算并扣减 token 预算；放不下时截断并标记，预算用尽后
 * 剩余页返回原因，明确告诉模型「直接基于已有内容回答」。
 */
import { tool } from 'ai';
import { z } from 'zod';
import type { PromptLanguage } from '@/lib/ai/context';
import type { PageImageResult, PageImageTurn } from './page-images';

/** 一次 read_pages 最多读取的页数（与工具参数描述一致）。 */
const MAX_PAGES = 10;

export interface ReadPagesState {
  referencePage: number;
  totalPages: number;
  /** 可读范围：引用页之前、之后各几页。 */
  pagesBefore: number;
  pagesAfter: number;
  /** 可读范围内各页的文字（不含引用页本身）。 */
  pages: Map<number, string>;
  budgetTokens: number;
  images?: { before: number; after: number; turn: PageImageTurn };
}

export interface ReadPagesItem {
  page: number;
  text?: string;
  truncated?: boolean;
  image_attached?: boolean;
  image_unavailable_reason?: string;
  unavailable_reason?: string;
}

export interface ReadPagesResult {
  pages: ReadPagesItem[];
  remaining_budget_tokens: number;
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 3));
}

/** 截到不超过 tokens 的最长前缀（按字符二分，避免切开代理对）。 */
function truncateToTokens(text: string, tokens: number): string {
  if (tokens <= 0) return '';
  if (estimateTokens(text) <= tokens) return text;
  let low = 0, high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(text.slice(0, middle)) <= tokens) low = middle; else high = middle - 1;
  }
  const last = low > 0 ? text.charCodeAt(low - 1) : 0;
  if (last >= 0xd800 && last <= 0xdbff) low -= 1;
  return text.slice(0, low);
}

export function readPages(state: ReadPagesState, requested: readonly number[]): ReadPagesResult {
  const unique = [...new Set(requested)];
  const results: ReadPagesItem[] = [];
  for (const page of unique) {
    if (page < 1 || page > state.totalPages) {
      results.push({ page, unavailable_reason: `页码超出课件范围（1 至 ${state.totalPages}）` });
      continue;
    }
    if (page === state.referencePage) {
      results.push({ page, unavailable_reason: '引用页内容已经在对话里' });
      continue;
    }
    if (page < state.referencePage - state.pagesBefore || page > state.referencePage + state.pagesAfter) {
      results.push({ page, unavailable_reason: `超出可读范围（引用页第 ${state.referencePage} 页之前 ${state.pagesBefore} 页、之后 ${state.pagesAfter} 页）` });
      continue;
    }
    const text = state.pages.get(page);
    if (!text) {
      results.push({ page, unavailable_reason: '该页没有可提供的文字' });
      continue;
    }
    const cost = estimateTokens(text);
    if (state.budgetTokens < cost) {
      const truncated = truncateToTokens(text, state.budgetTokens);
      state.budgetTokens = 0;
      if (!truncated) {
        results.push({ page, unavailable_reason: '上下文预算已用尽，请直接基于已有内容回答' });
        continue;
      }
      results.push({ page, text: truncated, truncated: true });
      continue;
    }
    state.budgetTokens -= cost;
    results.push({ page, text });
  }
  return { pages: results, remaining_budget_tokens: state.budgetTokens };
}

async function readPagesWithImages(state: ReadPagesState, requested: readonly number[]): Promise<ReadPagesResult> {
  const captures = new Map<number, PageImageResult>();
  const images = state.images;
  if (images) {
    await Promise.all([...new Set(requested)].map(async page => {
      if (page < 1 || page > state.totalPages || page === state.referencePage || !state.pages.has(page)
        || page < state.referencePage - Math.min(state.pagesBefore, images.before)
        || page > state.referencePage + Math.min(state.pagesAfter, images.after)) return;
      // Reservation is synchronous and shared across parallel tool calls, before any rendering starts.
      const result = await images.turn.request(page, cost => {
        if (state.budgetTokens < cost) return false;
        state.budgetTokens -= cost;
        return true;
      });
      captures.set(page, result);
    }));
  }
  const result = readPages(state, requested);
  for (const item of result.pages) {
    const capture = captures.get(item.page);
    if (!capture) continue;
    item.image_attached = capture.attached;
    if (capture.attached && !state.pages.get(item.page)) delete item.unavailable_reason;
    if (!capture.attached) item.image_unavailable_reason = capture.reason;
  }
  return result;
}

export function createReadPagesTool(state: ReadPagesState, language: PromptLanguage) {
  const { pagesBefore: before, pagesAfter: after } = state;
  return tool({
    description: language === 'en'
      ? `Read the text near the referenced PDF page (read-only, may be called concurrently). Only pages up to ${before} before and ${after} after the referenced page are available (the referenced page itself is already in the conversation); `
        + 'at most 10 pages per call, as an integer array. Call it only when you need definitions, derivations or surrounding context; do not read the whole deck. '
        + 'Pages within the configured image range also provide screenshots when supported, including scanned pages with no text. '
        + 'A context budget applies: when it is used up, pages come back empty with a reason and you must answer from what you already have.'
      : `读取当前引用的 PDF 课件页码附近的文字（只读，可并发调用）。只能读取引用页之前最多 ${before} 页、之后最多 ${after} 页（不含引用页本身，引用页内容已经在对话里）；`
        + '一次最多 10 页，页码写整数数组。需要对照定义/推导/上下文时再读，不要整篇通读；'
        + '图片范围内的页面在支持时还会提供截图，包含没有文字的扫描页；'
        + '受上下文预算限制，预算用尽时返回空正文与原因，此时直接基于已有内容回答。',
    inputSchema: z.object({
      pages: z.array(z.number().int()).min(1).max(MAX_PAGES).describe('要读取的页码数组（整数，1 至 10 个元素），例如 [4, 5, 7]'),
    }),
    execute: (input) => readPagesWithImages(state, input.pages),
  });
}
