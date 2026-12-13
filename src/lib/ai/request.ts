import { z } from 'zod';
import { imageMediaType, MAX_IMAGE_BYTES } from '@/lib/images';
import { CHAT_LIMITS } from '@/lib/settings';
import type { ChatRequest } from '@/lib/learning/types';

export const MAX_REQUEST_BYTES = 12 * 1024 * 1024;
/** 问题正文最多 4000 字（输入框上限），加上最多 CHAT_LIMITS.quotes.max 条引用（每条原文 ≤600 字，另有来源标题）。 */
const MAX_INPUT_LENGTH = 4000 + CHAT_LIMITS.quotes.max * 700;
const CONTEXT_PAGES = CHAT_LIMITS.contextPages.max;
const identifier = z.string().min(1).max(100);
const pageNumber = z.number().int().min(1).max(100000);
export const pageImageSchema = z.string().max(3 * 1024 * 1024).refine(value => {
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4 !== 0) return false;
  const bytes = Buffer.from(match[2], 'base64');
  return bytes.length <= MAX_IMAGE_BYTES && imageMediaType(bytes) === match[1];
}, '图片必须是有效的内嵌 PNG/JPEG，且不超过 2 MB。');
const material = z.object({ pageNumber, text: z.string().max(50000), image: pageImageSchema.optional() }).strict();
const nearbyMaterial = z.object({ pageNumber, text: z.string().max(8000), image: pageImageSchema.optional() }).strict();
const message = z.object({
  id: identifier, documentId: identifier, sequence: z.number().int().min(0),
  role: z.enum(['user', 'assistant']), pageNumber, kind: z.enum(['explain', 'question']),
  content: z.string().max(50000), status: z.enum(['pending', 'streaming', 'completed', 'stopped', 'error']),
  requestId: identifier, error: z.string().max(500).optional(),
}).strict();
const schema = z.object({
  sessionId: identifier, conversationId: identifier,
  // 新会话标题是原始文件名（可能很长）：截断而不是拒绝整次请求。
  sessionTitle: z.string().trim().transform(value => value.slice(0, 200)).optional(),
  documentId: identifier, requestId: identifier, pageNumber, totalPages: pageNumber,
  kind: z.enum(['explain', 'question']), input: z.string().trim().min(1).max(MAX_INPUT_LENGTH),
  // Markdown 课件只发原文，不附页面截图。
  currentPage: material, nearbyPages: z.array(nearbyMaterial).max(CONTEXT_PAGES * 2), history: z.array(message).max(120),
  attachments: z.array(z.uuid()).max(CHAT_LIMITS.screenshots.max).optional(),
  supportsPageImages: z.boolean().optional(),
}).strict().superRefine((data, context) => {
  if (data.pageNumber > data.totalPages || data.currentPage.pageNumber !== data.pageNumber) {
    context.addIssue({ code: 'custom', message: '当前页码无效。' });
  }
  const first = Math.max(1, data.pageNumber - CONTEXT_PAGES), last = Math.min(data.totalPages, data.pageNumber + CONTEXT_PAGES);
  if (data.nearbyPages.some(page => page.pageNumber === data.pageNumber || page.pageNumber < first || page.pageNumber > last)) {
    context.addIssue({ code: 'custom', message: '临近页材料必须位于当前页上下 20 页内且不含当前页。' });
  }
  if (new Set(data.nearbyPages.map(page => page.pageNumber)).size !== data.nearbyPages.length) {
    context.addIssue({ code: 'custom', message: '临近页材料重复。' });
  }
  if (data.kind !== 'explain' && data.nearbyPages.some(page => page.image)) {
    context.addIssue({ code: 'custom', message: '提问只允许发送当前页截图。' });
  }
  if (data.attachments?.length && data.kind !== 'question') {
    context.addIssue({ code: 'custom', message: '讲解不能附带截图。' });
  }
  if (data.attachments && new Set(data.attachments).size !== data.attachments.length) {
    context.addIssue({ code: 'custom', message: '截图重复。' });
  }
  if (data.history.some(item => item.documentId !== data.documentId || item.pageNumber > data.pageNumber || item.requestId === data.requestId || ['pending', 'streaming'].includes(item.status))) {
    context.addIssue({ code: 'custom', message: '历史消息归属或状态无效。' });
  }
  if (new Set(data.history.map(item => item.id)).size !== data.history.length || new Set(data.history.map(item => item.sequence)).size !== data.history.length) {
    context.addIssue({ code: 'custom', message: '历史消息重复。' });
  }
});
export function validateChatRequest(value: unknown): ChatRequest {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`请求无效：${parsed.error.issues[0]?.message ?? '字段不正确。'}`);
  return parsed.data;
}
export async function readRequest(request: Request) {
  if (!request.headers.get('content-type')?.includes('application/json')) throw new Error('请求必须使用 JSON。');
  if (Number(request.headers.get('content-length')) > MAX_REQUEST_BYTES) throw new Error('请求材料过大。');
  const reader = request.body?.getReader();
  if (!reader) throw new Error('请求内容为空。');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) { await reader.cancel(); throw new Error('请求材料过大。'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('JSON 请求格式无效。'); }
  return validateChatRequest(value);
}
