/** 按页校验来源、按稳定块 ID 对齐；每批成功后持久化，重试只补未完成块。 */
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
  blocks: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    text: z.string().trim().min(1).max(MAX_BLOCK_CHARS),
  })).min(1).max(MAX_TRANSLATION_BLOCKS),
}).refine(input => input.blocks.reduce((total, block) => total + block.text.length, 0) <= MAX_TRANSLATION_CHARS
  && new Set(input.blocks.map(block => block.id)).size === input.blocks.length);

export type TranslationInput = z.output<typeof TranslationInput>;

export function translationInput(value: unknown): TranslationInput {
  return parse(TranslationInput, value, INPUT_INVALID);
}

export type TranslationBlock = { id: string; status: 'translated' | 'unchanged' | 'missing' | 'failed'; text?: string };
export type TranslationPage = { blocks: TranslationBlock[]; complete: boolean; error?: string };
const CompletedBlock = z.discriminatedUnion('status', [
  z.object({ id: z.string(), status: z.literal('translated'), text: z.string().trim().min(1) }),
  z.object({ id: z.string(), status: z.literal('unchanged'), text: z.string().optional() }),
]);

function settled(block: TranslationBlock): boolean {
  return block.status === 'translated' || block.status === 'unchanged';
}

function pageState(blocks: TranslationBlock[]): TranslationPage {
  const complete = blocks.every(settled);
  return { blocks, complete, ...(!complete ? { error: TRANSLATION_FAILURE } : {}) };
}

/** IDs are stable within this page's source revision; never align a model reply by array position. */
function acceptedBlock(value: unknown, source: TranslationInput['blocks'][number]): TranslationBlock | null {
  const parsed = CompletedBlock.safeParse(value);
  if (!parsed.success || parsed.data.id !== source.id) return null;
  if (parsed.data.status === 'unchanged') {
    if (parsed.data.text !== undefined && parsed.data.text !== source.text) return null;
    return { id: source.id, status: 'unchanged', text: source.text };
  }
  return parsed.data.text === source.text ? null : parsed.data;
}

function restorePage(input: TranslationInput, raw: unknown, hash: string): TranslationPage {
  let saved: unknown;
  try { saved = JSON.parse(String(raw)); } catch { saved = null; }
  const legacy = Array.isArray(saved) && saved.length === input.blocks.length && hash === createHash('sha256')
    .update(JSON.stringify([input.source, input.blocks.map(block => block.text)])).digest('hex') ? saved : null;
  const parsed = z.object({ version: z.literal(2), blocks: z.array(CompletedBlock) }).safeParse(saved);
  const byId = new Map(hash === sourceHash(input) && parsed.success ? parsed.data.blocks.map(block => [block.id, block]) : []);
  return pageState(input.blocks.map((source, index) => {
    // Legacy original-text fallbacks are ambiguous: only reuse actual non-empty translations.
    const text = legacy?.[index];
    const value = typeof text === 'string' && text.trim() && text !== source.text
      ? { id: source.id, status: 'translated', text } : byId.get(source.id);
    return acceptedBlock(value, source) ?? { id: source.id, status: 'missing' };
  }));
}

function sourceHash(input: TranslationInput): string {
  return createHash('sha256').update(JSON.stringify([input.source, input.blocks])).digest('hex');
}

/** 校验会话与原文摘要，恢复已完成块；缺失块保留 missing 状态。 */
export function cachedTranslation(db: Db, sessionId: string, input: TranslationInput): TranslationPage {
  const session = isUuid(sessionId)
    ? db.get<{ total_pages: number }>('SELECT total_pages FROM sessions WHERE id = ?', [sessionId]) : undefined;
  if (!session) throw new LearningNotFoundError(SESSION_MISSING);
  if (input.page > Number(session.total_pages)) throw new LearningInputError('页码无效。');
  const cached = db.get<{ content: string; source_hash: string }>(
    `SELECT content, source_hash FROM translations
     WHERE session_id = ? AND page_number = ? AND target_language = ?`,
    [sessionId, input.page, input.target],
  );
  return restorePage(input, cached?.content, cached?.source_hash ?? '');
}

export function translationSystem(source: TranslationInput['source'], target: string): string {
  const from = source === 'auto' ? '原文语言（自行识别）' : TRANSLATION_LANGUAGES[source];
  return `你是课件翻译引擎。用户消息是 JSON 对象 {"blocks": [{"id":"b0","text":"原文"}]}。
请将各 text 从${from}翻译成${TRANSLATION_LANGUAGES[target]}，输出 json。
规则：
- 按整段语义翻译，术语一致。每项保留原 id，不合并或拆分文本块；返回顺序不重要。
- 数字、公式、变量名、代码、单位、网址保持原样；专名用通行译名，没有通行译名则保留。
- 翻译成功返回 {"id":"b0","status":"translated","text":"译文"}，text 不得为空。
- 已是目标语言或确实无需翻译，明确返回 {"id":"b0","status":"unchanged"}，不要用空串代表成功。
- 不要解释或添加前后缀。无法完成的项可以省略，不能把漏译伪装成 unchanged。
输出格式：{"translations": [{"id":"b0","status":"translated","text":"译文"}]}。`;
}

/** 按原文字数把文本块分成几次请求（保持顺序；单个超长块独占一次）。 */
function chunked(blocks: TranslationInput['blocks']): TranslationInput['blocks'][] {
  const chunks: TranslationInput['blocks'][] = [];
  let current: TranslationInput['blocks'] = [], size = 0;
  for (const block of blocks) {
    if (current.length && size + block.text.length > CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(block);
    size += block.text.length;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/** 仅生成未完成块，每批校验后立即保存，后续失败不会丢掉已完成结果。 */
export async function translateBlocks(model: ResolvedModel, input: TranslationInput, previous: TranslationPage,
  signal: AbortSignal, checkpoint: (page: TranslationPage) => Promise<void>): Promise<TranslationPage> {
  const system = translationSystem(input.source, input.target);
  const { outputTokens, timeoutMs } = modelConfiguration();
  const states = new Map(previous.blocks.map(block => [block.id, block]));
  const missing = input.blocks.filter(block => !settled(states.get(block.id)!));
  for (const blocks of chunked(missing)) {
    signal.throwIfAborted();
    let output: unknown[];
    try {
      const content = JSON.stringify({ blocks });
      const result = await completeText(model, {
        system,
        messages: [{ role: 'user', content }],
        maxOutputTokens: outputTokens,
        temperature: 0.2,
        json: true,
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
      if (result.finishReason === 'length') throw new Error('translation output truncated');
      output = z.object({ translations: z.array(z.unknown()) }).parse(JSON.parse(stripCodeFence(result.text))).translations;
    } catch (cause) {
      if (signal.aborted) throw cause;

      for (const block of blocks) states.set(block.id, { id: block.id, status: 'failed' });
      console.warn('[translation] model request failed:', cause);
      break;
    }
    const counts = new Map<string, number>();
    const values = new Map<string, unknown>();
    for (const value of output) {
      if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string') continue;
      counts.set(value.id, (counts.get(value.id) ?? 0) + 1);
      values.set(value.id, value);
    }
    let changed = false;
    for (const source of blocks) {
      const accepted = counts.get(source.id) === 1 ? acceptedBlock(values.get(source.id), source) : null;
      states.set(source.id, accepted ?? { id: source.id, status: counts.has(source.id) ? 'failed' : 'missing' });
      changed ||= accepted !== null;
    }
    // Persist each validated batch before attempting the next one. Never save missing/failed as original text.
    if (changed) await checkpoint(pageState(input.blocks.map(block => states.get(block.id)!)));
  }
  return pageState(input.blocks.map(block => states.get(block.id)!));
}

/** 写入（或覆盖）一页的译文缓存；会话已被删除时什么也不写。 */
export function saveTranslation(db: Db, sessionId: string, input: TranslationInput,
  page: TranslationPage, now = Date.now()): void {
  const completed = page.blocks.filter(settled);
  if (!completed.length) return;
  db.transaction(() => {
    if (!db.get('SELECT id FROM sessions WHERE id = ?', [sessionId])) return;
    const previous = db.get<{ content: string; source_hash: string }>(
      'SELECT content, source_hash FROM translations WHERE session_id = ? AND page_number = ? AND target_language = ?',
      [sessionId, input.page, input.target]);
    const saved = restorePage(input, previous?.content, previous?.source_hash ?? '');
    const merged = new Map(saved.blocks.filter(settled).map(block => [block.id, block]));
    for (const block of completed) merged.set(block.id, block);
    db.run(
      `INSERT INTO translations (session_id, page_number, target_language, source_hash, content, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (session_id, page_number, target_language)
       DO UPDATE SET source_hash = excluded.source_hash, content = excluded.content, updated_at = excluded.updated_at`,
      [sessionId, input.page, input.target, sourceHash(input), JSON.stringify({ version: 2, blocks: [...merged.values()] }), now],
    );
  });
}
