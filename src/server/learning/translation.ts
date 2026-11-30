/**
 * 课件「一键翻译」的服务端：浏览器按页提交预览上提取的文本块，这里经「翻译」功能模型翻成目标语言。
 * 译文按（会话、页、目标语言）缓存在 translations 表，原文块或源语言变化（source_hash 不同）才重新翻译；
 * 命中缓存不调用模型。
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { modelConfiguration } from '@/lib/ai/provider';
import { completeText } from '@/server/ai/complete';
import type { Db } from '@/server/db';
import { stripCodeFence } from '@/server/memory/text';
import type { ResolvedModel } from '@/server/settings';
import { TRANSLATION_LANGUAGES, isTranslationLanguage } from './languages';
import { LearningInputError, LearningNotFoundError, SESSION_MISSING, isUuid, parse } from './store';

export const TRANSLATION_FAILURE = '翻译失败，请稍后重试。';
const INPUT_INVALID = '翻译内容无效。';
/** 一页最多的文本块数与字数（远大于课件常见的页面；更大的页面由浏览器拆开提交不现实，直接拒绝）。 */
export const MAX_TRANSLATION_BLOCKS = 400;
export const MAX_TRANSLATION_CHARS = 30_000;
const MAX_BLOCK_CHARS = 4_000;
/** 一次模型请求的原文字数上限：更长的页面拆成几次请求，每次的输出都在默认的输出预算内。 */
const CHUNK_CHARS = 3_000;

const Language = z.string().refine(isTranslationLanguage);
const TranslationInput = z.object({
  page: z.number().int().min(1).max(10_000),
  source: z.union([z.literal('auto'), Language]),
  target: Language,
  blocks: z.array(z.string().trim().min(1).max(MAX_BLOCK_CHARS)).min(1).max(MAX_TRANSLATION_BLOCKS),
}).refine(input => input.blocks.reduce((total, block) => total + block.length, 0) <= MAX_TRANSLATION_CHARS);

export type TranslationInput = z.output<typeof TranslationInput>;

export function translationInput(value: unknown): TranslationInput {
  return parse(TranslationInput, value, INPUT_INVALID);
}

function sourceHash(input: TranslationInput): string {
  return createHash('sha256').update(JSON.stringify([input.source, input.blocks])).digest('hex');
}

/** 确认会话与页码；返回与本次原文一致的缓存译文（没有时返回 null）。 */
export function cachedTranslation(db: Db, sessionId: string, input: TranslationInput): string[] | null {
  const session = isUuid(sessionId)
    ? db.get<{ total_pages: number }>('SELECT total_pages FROM sessions WHERE id = ?', [sessionId])
    : undefined;
  if (!session) throw new LearningNotFoundError(SESSION_MISSING);
  if (input.page > Number(session.total_pages)) throw new LearningInputError('页码无效。');
  const cached = db.get<{ content: string }>(
    `SELECT content FROM translations
     WHERE session_id = ? AND page_number = ? AND target_language = ? AND source_hash = ?`,
    [sessionId, input.page, input.target, sourceHash(input)],
  );
  if (!cached) return null;
  try {
    const parsed = z.array(z.string()).length(input.blocks.length).safeParse(JSON.parse(cached.content));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

export function translationSystem(source: TranslationInput['source'], target: string): string {
  const from = source === 'auto' ? '原文语言（自行识别）' : TRANSLATION_LANGUAGES[source];
  return `你是课件翻译引擎。用户消息是一个 JSON 对象 {"blocks": [...]}，每一项是课件某一页上的一个文本块（标题、要点、段落或表格单元格，原文中的换行已合并）。
请把每一项从${from}翻译成${TRANSLATION_LANGUAGES[target]}，输出 json。
规则：
- 按整段语义翻译，译文自然、术语准确，同一页内的术语前后一致。
- 数字、公式、变量名、代码、单位和网址保持原样；人名、机构名等专有名词用通行译名，没有通行译名时保留原文。
- 某一项已经是目标语言，或只有编号、符号时，原样返回。
- 不要解释，不要添加编号、引号或前后缀，也不要合并或拆分文本块。
输出格式：{"translations": ["第 1 项的译文", "第 2 项的译文"]}，数组长度与 blocks 相同、顺序一一对应。`;
}

/** 按原文字数把文本块分成几次请求（保持顺序；单个超长块独占一次）。 */
function chunked(blocks: readonly string[]): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [], size = 0;
  for (const block of blocks) {
    if (current.length && size + block.length > CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(block);
    size += block.length;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/** 模型回复里的译文数组；不是 JSON 对象或条数不符时返回 null。 */
function translationValues(text: string, expected: number): unknown[] | null {
  try {
    const parsed = z.object({ translations: z.array(z.unknown()).length(expected) }).safeParse(JSON.parse(stripCodeFence(text)));
    return parsed.success ? parsed.data.translations : null;
  } catch { return null; }
}

/** 调用模型翻译一页的文本块；模型输出截断、不是 JSON 或条数不符时抛错（不写缓存）。 */
export async function translateBlocks(model: ResolvedModel, input: TranslationInput, signal: AbortSignal): Promise<string[]> {
  const system = translationSystem(input.source, input.target);
  const { outputTokens, timeoutMs } = modelConfiguration();
  const translations: string[] = [];
  for (const blocks of chunked(input.blocks)) {
    const result = await completeText(model, {
      system,
      messages: [{ role: 'user', content: JSON.stringify({ blocks }) }],
      maxOutputTokens: outputTokens,
      temperature: 0.2,
      json: true,
      abortSignal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (result.finishReason === 'length') throw new Error('translation output truncated');
    const values = translationValues(result.text, blocks.length);
    if (!values) throw new Error('translation output does not match the blocks');
    // 某一项为空（模型漏译）时保留原文，不让一整页失败。
    values.forEach((value, index) => {
      const text = typeof value === 'string' ? value.trim() : '';
      translations.push(text || blocks[index]);
    });
  }
  return translations;
}

/** 写入（或覆盖）一页的译文缓存；会话已被删除时什么也不写。 */
export function saveTranslation(db: Db, sessionId: string, input: TranslationInput,
  translations: readonly string[], now = Date.now()): void {
  db.run(
    `INSERT INTO translations (session_id, page_number, target_language, source_hash, content, updated_at)
     SELECT id, ?, ?, ?, ?, ? FROM sessions WHERE id = ?
     ON CONFLICT (session_id, page_number, target_language)
     DO UPDATE SET source_hash = excluded.source_hash, content = excluded.content, updated_at = excluded.updated_at`,
    [input.page, input.target, sourceHash(input), JSON.stringify(translations), now, sessionId],
  );
}
