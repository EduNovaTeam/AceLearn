/**
 * 确定性 token 估算：每 3 个 UTF-8 字节 1 token（比常见的 4 字节更保守），消息固定开销 8，
 * 文本块额外 +2，图片按 8192（original 细节 16384）保守预留。provider 未回报用量时，
 * 压缩与预算都依赖它。
 */
import { createHash } from 'node:crypto';

export const TOKEN_ESTIMATOR_VERSION = 'utf8-v1';
export const MESSAGE_OVERHEAD_TOKENS = 8;
export const DEFAULT_IMAGE_TOKENS = 8192;
export const ORIGINAL_IMAGE_TOKENS = 16384;

/** 参与估算的最小消息形状（OpenAI 兼容或 AI SDK 消息都可直接传入）。 */
export interface EstimableMessage {
  role?: unknown;
  content?: unknown;
}

export function estimateText(text: unknown): number {
  const raw = typeof text === 'string' ? text : String(text ?? '');
  return Math.ceil(Buffer.byteLength(raw, 'utf8') / 3);
}

/** 最长可容纳的 UTF-8 前缀；不能在一个代理对中间截断。 */
export function truncateToTokens(text: string, tokens: number): string {
  if (tokens <= 0) return '';
  if (estimateText(text) <= tokens) return text;
  let low = 0, high = Math.min(text.length, tokens * 3);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateText(text.slice(0, middle)) <= tokens) low = middle;
    else high = middle - 1;
  }
  const last = text.charCodeAt(low - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? low - 1 : low);
}

/** 稳定 JSON：对象键排序，保证同样的内容永远得到同样的估算与哈希。 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

function estimateContent(content: unknown): number {
  if (typeof content === 'string') return estimateText(content);
  if (!Array.isArray(content)) return estimateText(canonicalJson(content));
  let total = 0;
  for (const part of content) {
    if (!part || typeof part !== 'object') {
      total += estimateText(part);
      continue;
    }
    const record = part as Record<string, unknown>;
    const type = String(record.type ?? '');
    if (type === 'text' || type === 'input_text' || type === 'output_text') {
      total += estimateText(record.text) + 2;
    } else if (type === 'image_url' || type === 'input_image') {
      const image = record.image_url;
      const detail = image && typeof image === 'object' ? (image as Record<string, unknown>).detail : record.detail;
      total += detail === 'original' ? ORIGINAL_IMAGE_TOKENS : DEFAULT_IMAGE_TOKENS;
    } else if (type === 'file' || type === 'image') {
      // AI SDK 的内嵌图片块（type:'file'）内容本身是 base64，不能按文本估算。
      total += DEFAULT_IMAGE_TOKENS;
    } else {
      total += estimateText(canonicalJson(record));
    }
  }
  return total;
}

export function estimateMessage(message: EstimableMessage): number {
  return MESSAGE_OVERHEAD_TOKENS + estimateText(message.role) + estimateContent(message.content ?? '');
}

export function estimateMessages(messages: readonly EstimableMessage[]): number {
  let total = 3;
  for (const message of messages) total += estimateMessage(message);
  return total;
}

/** 提示词指纹（sha256），用于把 provider 实测用量与具体提示词对应起来。 */
export function promptHash(messages: readonly EstimableMessage[]): string {
  return createHash('sha256').update(canonicalJson(messages), 'utf8').digest('hex');
}
