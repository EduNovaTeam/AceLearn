/**
 * 每轮上下文组装（服务端唯一真值）。
 *
 * 结构固定为：静态系统规则 → checkpoint 前缀（user）→ 原文历史（user/assistant，
 * 带页码与状态标签）→ 本轮 user（页面材料 → 用户输入）。易变内容全部放最后，
 * 前面的字节在压缩前后保持稳定，便于上游 token 前缀缓存。
 *
 * 页面去重规则：若最近的原文用户消息连续引用同一页（中间没有别的页引用），当前页材料
 * 只渲染在该连续段的第一条历史消息里（图片也放那里）；本轮只写
 * 「【当前引用：第 n 页（课件内容见上文第 n 页材料）】」。若连到原文边界而 checkpoint
 * 已覆盖更早消息，则无法确认段首未被压缩，按「没有相近上文」处理，材料照常重发。
 */
import type { ModelMessage, UserContent } from 'ai';
import { teachingRules, type PromptLanguage } from '@/lib/ai/context';
import { modelConfiguration } from '@/lib/ai/provider';
import type { ChatRequest } from '@/lib/learning/types';
import { CHAT_LIMITS } from '@/lib/settings';
import { envInt } from '@/server/config';
import type { Db } from '@/server/db';
import {
  ChatContextBudgetError,
  ChatContextCompactionError,
  ChatContextConflictError,
  checkpointNeedsRewrite,
  checkpointPrefix,
  commitCheckpoint,
  compactCheckpoint,
  historyTokenBudget,
  loadCheckpointSnapshot,
  maxCompactionAttempts,
  rawSourceHash,
  recentUserTurns,
  safetyMarginTokens,
  selectCompactionCutoff,
  type CheckpointSnapshot,
  type CompactionRunner,
  type GeneratedCheckpoint,
  type PromptSourceMessage,
  type StoredMessage,
} from './compaction';
import { parseMessageContent } from './store';
import { estimateMessages, type EstimableMessage } from './tokens';

/** 单页送入模型的文字上限（前后页各 8000 字符，与请求校验一致）。 */
export const PAGE_TEXT_LIMIT = 8000;

export interface ChatCapabilities {
  imageInput: boolean;
  toolCalls: boolean;
  contextCompaction: boolean;
  memory?: boolean;
  personalization?: boolean;
  search?: boolean;
}

export interface HistoryEntry {
  role: 'user' | 'assistant';
  text: string;
  /** 只有被「页面材料前移」命中的那条历史 user 消息带当前页截图（data URL）。 */
  image?: string;
}

export interface PreparedContext {
  /** 静态教学规则（不含页码，前缀缓存友好）。 */
  system: string;
  /** [checkpoint 前缀] + 原文历史，按时间升序。 */
  history: HistoryEntry[];
  current: { text: string; image: string | null; extraImages: string[] };
  /** 可供 read_pages 读取的引用页前后页面文字（question 专用，范围见「设置 → 对话」）。 */
  pageLibrary: Map<number, string>;
  estimatedTokens: number;
  inputBudget: number;
  checkpointVersion: number;
  coveredThroughMessageId: number | null;
}

export interface CompactionRuntime {
  modelName: string;
  contextWindowTokens: number;
  runner: CompactionRunner;
}

export interface PrepareChatContextOptions {
  db: Db;
  sessionId: string;
  currentUserMessageId: number;
  request: ChatRequest;
  /** 本轮功能模型 id（写入 checkpoint 的 target_model）。 */
  modelId: string;
  contextWindowTokens: number;
  language: PromptLanguage;
  capabilities: ChatCapabilities;
  /** 启用上下文压缩时必填。 */
  compaction?: CompactionRuntime;
  /** 本轮保留的输出 token；缺省按 kind 取 MODEL_OUTPUT_TOKENS / MODEL_EXPLAIN_OUTPUT_TOKENS。 */
  outputTokens?: number;
  /** 已渲染的用户画像/记忆片段（注入到本轮 user 消息，不进入 system）。 */
  memorySection?: string;
  /** 本轮提问附带的截图（data URL，对话输入框的「截图」）；只随这一轮发送。 */
  screenshots?: readonly string[];
  /**
   * 续写前强制压缩一次历史（不看历史软阈值）：本轮回答因输出上限被截断时，
   * 用压缩后的历史重发，给续写腾出上下文空间。
   */
  forceCompaction?: boolean;
}

interface HistoryBudgetEntry extends EstimableMessage { role: 'user' | 'assistant'; content: string }

function statusLabel(status: string | undefined): string {
  if (status === 'stopped') return '已停止，回答未完成';
  if (status === 'failed') return '失败，回答未完成';
  if (status === 'streaming') return '未完成';
  return '已完成';
}

export function historyRowText(row: StoredMessage): string {
  const parsed = parseMessageContent(row.content);
  const label = parsed.page ? `【第 ${parsed.page} 页；${statusLabel(row.status)}】` : `【${statusLabel(row.status)}】`;
  return `${label}\n${parsed.text}`;
}

function historyMessages(checkpoint: CheckpointSnapshot, rows: readonly StoredMessage[]): HistoryBudgetEntry[] {
  const messages: HistoryBudgetEntry[] = [];
  if (checkpoint.checkpointText) messages.push({ role: 'user', content: checkpointPrefix(checkpoint.checkpointText) });
  for (const row of rows) {
    if (row.role !== 'user' && row.role !== 'assistant') continue;
    messages.push({ role: row.role, content: historyRowText(row) });
  }
  return messages;
}

function materialBlock(pageNumber: number, text: string, imageIndex: number | null): string {
  const marker = imageIndex === null ? '' : `\n【图片 ${imageIndex}】`;
  const empty = imageIndex === null ? '本页无可提取文字（未附截图）。' : '本页无可提取文字，请依据页面图片。';
  return `【课件材料：第 ${pageNumber} 页】${marker}\n${text.trim() || empty}`;
}

/** 写进模型上下文的提问原文后缀：后续轮次只知道这一轮附过截图，看不到图片本身。 */
export function screenshotMarker(count: number): string {
  return `【附截图 ${count} 张，仅随这条提问发送】`;
}

/**
 * 本轮截图说明：附上的截图对应的图片序号；关闭图片输入时只告诉模型有几张截图。
 * 截图张数由「设置 → 对话」限制，不占 MODEL_MAX_IMAGES（它只限制课件页图片）。
 */
function screenshotBlock(total: number, imageIndexes: readonly number[]): string {
  if (!imageIndexes.length) return `【用户附了 ${total} 张截图，但当前模型未开启图片输入，看不到截图内容】`;
  return `【用户截图：${imageIndexes.map((index, order) => `截图 ${order + 1} 见图片 ${index}`).join('；')}】`;
}

/** 最近原文用户消息里是否已引用当前页（连续段）。返回段首那一行的 id。 */
function pageRunStart(rows: readonly StoredMessage[], pageNumber: number, checkpoint: CheckpointSnapshot): number | null {
  const userRows = rows.filter(row => row.role === 'user');
  if (!userRows.length) return null;
  const pages = userRows.map(row => parseMessageContent(row.content).page);
  let index = pages.length;
  while (index > 0 && pages[index - 1] === pageNumber) index -= 1;
  if (index === pages.length) return null;
  // 段首正好是原文边界：checkpoint 已覆盖更早消息时，无法确认段首没被压缩，按无相近上文处理。
  if (index === 0 && checkpoint.coveredThroughMessageId !== null) return null;
  return userRows[index].id;
}

function splitImage(dataUrl: string): { mediaType: 'image/png' | 'image/jpeg'; data: string } {
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new Error('页面图片格式无效。');
  return { mediaType: match[1] as 'image/png' | 'image/jpeg', data: match[2] };
}

function filePart(dataUrl: string) {
  const image = splitImage(dataUrl);
  return { type: 'file' as const, mediaType: image.mediaType, data: { type: 'data' as const, data: image.data } };
}

function estimateTokensOf(text: string): number {
  return Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 3));
}

/** 截到不超过 tokens 的最长前缀（按字符二分，避免切开代理对）。 */
function truncateToTokens(text: string, tokens: number): string {
  if (tokens <= 0) return '';
  if (estimateTokensOf(text) <= tokens) return text;
  let low = 0, high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokensOf(text.slice(0, middle)) <= tokens) low = middle; else high = middle - 1;
  }
  const last = low > 0 ? text.charCodeAt(low - 1) : 0;
  if (last >= 0xd800 && last <= 0xdbff) low -= 1;
  return text.slice(0, low);
}

interface AssembleOptions {
  language: PromptLanguage;
  imageInput: boolean;
  /** question 且关闭工具调用：临近页正文直接内联（受预算限制）。 */
  inlineNearby: boolean;
  maxImages: number;
  memorySection: string;
  extraTools: { write: boolean; recall: boolean; search: boolean };
  screenshots: readonly string[];
}

function assemble(
  checkpoint: CheckpointSnapshot,
  rows: readonly StoredMessage[],
  request: ChatRequest,
  options: AssembleOptions,
  inputBudget: number,
): PreparedContext {
  const page = request.pageNumber;
  const runStart = pageRunStart(rows, page, checkpoint);
  const history: HistoryEntry[] = [];
  const currentImages: string[] = [];
  const maxImages = options.maxImages;

  let imageIndex = 0;
  if (checkpoint.checkpointText) history.push({ role: 'user', text: checkpointPrefix(checkpoint.checkpointText) });
  if (runStart !== null && options.imageInput) imageIndex = 1;
  for (const row of rows) {
    if (row.role !== 'user' && row.role !== 'assistant') continue;
    let text = historyRowText(row);
    const isRunStart = runStart !== null && row.id === runStart;
    const image = options.imageInput && isRunStart ? request.currentPage.image : undefined;
    // 页面材料前移到段首：即使关闭图片输入，也要把本页文字放在历史里，否则本轮只剩引用标记。
    if (isRunStart) text = `${materialBlock(page, request.currentPage.text, image ? 1 : null)}\n${text}`;
    history.push({ role: row.role, text, ...(image ? { image } : {}) });
  }

  const sections: string[] = [];
  if (options.memorySection.trim()) sections.push(options.memorySection.trim());
  let currentImage: string | null = null;
  let nextImage = imageIndex + 1;
  // 当前页截图无论放在历史还是本轮都计入总张数（MODEL_MAX_IMAGES）。
  let imageCount = 1;
  if (runStart === null) {
    currentImage = options.imageInput ? request.currentPage.image ?? null : null;
    sections.push(materialBlock(page, request.currentPage.text, currentImage ? nextImage : null));
    if (currentImage) nextImage += 1;
  } else {
    sections.push(`【当前引用：第 ${page} 页（课件内容见上文第 ${page} 页材料）】`);
  }

  const nearby = request.nearbyPages
    .filter(item => item.pageNumber !== page && Math.abs(item.pageNumber - page) <= CHAT_LIMITS.contextPages.max && item.pageNumber <= request.totalPages)
    .sort((left, right) => left.pageNumber - right.pageNumber);
  if (request.kind === 'explain') {
    for (const item of nearby) {
      let index: number | null = null;
      if (options.imageInput && item.image && !item.text.trim() && imageCount < maxImages) {
        index = nextImage;
        nextImage += 1;
        imageCount += 1;
        currentImages.push(item.image);
      }
      const text = item.text.length > PAGE_TEXT_LIMIT
        ? `${item.text.slice(0, PAGE_TEXT_LIMIT - 20)}\n【页文字节选】`
        : item.text;
      sections.push(materialBlock(item.pageNumber, text, index));
    }
  } else if (options.inlineNearby) {
    // 关闭工具调用时：临近页正文按「离当前页由近到远」内联，预算用尽即停。
    let remaining = envInt('AGENT_READ_PAGES_TOKEN_BUDGET', 12_000, 0, 200_000);
    const ordered = [...nearby].sort((left, right) => Math.abs(left.pageNumber - page) - Math.abs(right.pageNumber - page) || left.pageNumber - right.pageNumber);
    for (const item of ordered) {
      if (remaining <= 0) break;
      const text = item.text.trim();
      if (!text) continue;
      const cost = estimateTokensOf(text);
      const clipped = cost > remaining ? truncateToTokens(text, remaining) : text;
      remaining -= Math.min(cost, remaining);
      if (!clipped) break;
      sections.push(materialBlock(item.pageNumber, clipped, null));
    }
  }
  // 提问附带的截图全部随本轮发送（关闭图片输入时只用文字告诉模型）。
  const screenshots = request.kind === 'question' ? options.screenshots : [];
  if (screenshots.length) {
    const indexes: number[] = [];
    if (options.imageInput) {
      for (const screenshot of screenshots) {
        currentImages.push(screenshot);
        indexes.push(nextImage);
        nextImage += 1;
      }
    }
    sections.push(screenshotBlock(screenshots.length, indexes));
  }
  // Material labels, the explain trigger and earlier turns may be Chinese; restate the UI language right before
  // the user's words so the answer follows it.
  if (options.language === 'en') sections.push('[Respond in English.]');
  sections.push(request.input);
  const currentText = sections.join('\n\n');
  const system = teachingRules(
    request.kind,
    options.language,
    !options.inlineNearby,
    request.kind === 'question' && !options.inlineNearby ? options.extraTools : undefined,
  );

  const estimable: EstimableMessage[] = [{ role: 'system', content: system }];
  for (const entry of history) {
    estimable.push({ role: entry.role, content: entry.image ? [{ type: 'text', text: entry.text }, filePart(entry.image)] : entry.text });
  }
  const currentParts: unknown[] = [{ type: 'text', text: currentText }];
  for (const image of [currentImage, ...currentImages]) if (image) currentParts.push(filePart(image));
  estimable.push({ role: 'user', content: currentParts });
  const estimatedTokens = estimateMessages(estimable);

  const pageLibrary = new Map<number, string>();
  for (const item of request.nearbyPages) {
    if (item.pageNumber === page || Math.abs(item.pageNumber - page) > CHAT_LIMITS.contextPages.max || item.pageNumber > request.totalPages) continue;
    pageLibrary.set(item.pageNumber, item.text.slice(0, PAGE_TEXT_LIMIT));
  }

  return {
    system,
    history,
    current: { text: currentText, image: currentImage, extraImages: currentImages },
    pageLibrary,
    estimatedTokens,
    inputBudget,
    checkpointVersion: checkpoint.version,
    coveredThroughMessageId: checkpoint.coveredThroughMessageId,
  };
}

/** 直连模型：系统提示词单独下发，历史与当前轮按 role 组织。 */
export function toModelMessages(prepared: PreparedContext): { system: string; messages: ModelMessage[] } {
  const messages: ModelMessage[] = [];
  for (const entry of prepared.history) {
    if (entry.image) {
      // 只有 user 消息会携带前移的页面截图；assistant 消息永远是纯文本。
      messages.push({ role: 'user', content: [{ type: 'text', text: entry.text }, filePart(entry.image)] });
    } else {
      messages.push(entry.role === 'assistant'
        ? { role: 'assistant', content: entry.text }
        : { role: 'user', content: entry.text });
    }
  }
  const current: UserContent = [{ type: 'text', text: prepared.current.text }];
  for (const image of [prepared.current.image, ...prepared.current.extraImages]) if (image) current.push(filePart(image));
  messages.push({ role: 'user', content: current });
  return { system: prepared.system, messages };
}

interface TrimOptions {
  db: Db;
  /** 历史预算：既决定是否压缩，也决定 checkpoint 上限。 */
  budget: number;
  modelId: string;
  contextLimit: number;
  compaction: CompactionRuntime;
}

/**
 * 只保留每页的正式讲解（最近一次完成）及其后最近一次已结束的未完成尝试：
 * 被重新讲解替换掉的旧讲解不再进模型。
 */
export function currentHistoryRows(rows: readonly StoredMessage[]): StoredMessage[] {
  const parsed = rows.map(row => ({ row, meta: parseMessageContent(row.content) }));
  const answersByPage = new Map<number, typeof parsed>();
  for (const item of parsed) {
    if (item.meta.kind !== 'explain' || item.row.role !== 'assistant' || !item.meta.page) continue;
    answersByPage.set(item.meta.page, [...(answersByPage.get(item.meta.page) ?? []), item]);
  }
  const kept = new Set<string>();
  for (const answers of answersByPage.values()) {
    const newestFirst = [...answers].sort((left, right) => right.row.id - left.row.id);
    const formal = newestFirst.find(item => item.row.status === 'done');
    const draft = newestFirst.find(item => item.row.status !== 'done' && (!formal || item.row.id > formal.row.id));
    if (formal?.meta.requestId) kept.add(formal.meta.requestId);
    if (draft?.meta.requestId && draft.row.status !== 'streaming') kept.add(draft.meta.requestId);
  }
  return parsed
    .filter(item => item.meta.kind !== 'explain' || !item.meta.requestId || kept.has(item.meta.requestId))
    .map(item => item.row);
}

/** 本轮模型可见的原文：去掉被替换的讲解，以及页码晚于当前页的轮次（不默认用户理解后页）。 */
function visibleRows(rows: readonly StoredMessage[], pageNumber: number): StoredMessage[] {
  return currentHistoryRows(rows).filter(row => {
    const page = parseMessageContent(row.content).page;
    return !page || page <= pageNumber;
  });
}

function compactionSource(rows: readonly StoredMessage[]): PromptSourceMessage[] {
  return currentHistoryRows(rows)
    .filter(row => row.role === 'user' || row.role === 'assistant')
    .map(row => ({ role: row.role as 'user' | 'assistant', content: historyRowText(row) }));
}

/** 持久化压缩一轮：把 cutoff 之前的原文压进 checkpoint（CAS 失败由调用方重试）。 */
async function persistCompaction(
  options: TrimOptions,
  checkpoint: CheckpointSnapshot,
  rows: readonly StoredMessage[],
  cutoff: number | null,
): Promise<void> {
  const sourceRows = cutoff === null ? [] : rows.filter(row => row.id <= cutoff);
  const sourceMessages = compactionSource(sourceRows);
  const generated: GeneratedCheckpoint = cutoff !== null && !sourceMessages.length && !checkpointNeedsRewrite(checkpoint, options.budget)
    ? { text: checkpoint.checkpointText, modelName: checkpoint.compactionModel ?? '', inputTokens: 0, checkpointTokens: 0 }
    : await compactCheckpoint({
      priorCheckpoint: checkpoint.checkpointText,
      sourceMessages,
      targetInputBudget: options.budget,
      compactorContextLimit: options.compaction.contextWindowTokens,
      modelName: options.compaction.modelName,
      runner: options.compaction.runner,
    });
  const targetThrough = cutoff ?? checkpoint.coveredThroughMessageId;
  if (targetThrough === null) throw new ChatContextBudgetError('没有可写入检查点的原文区间。');
  commitCheckpoint(options.db, {
    checkpoint,
    sourceRows,
    targetThrough,
    generated,
    targetModel: options.modelId,
    targetContextLimit: options.contextLimit,
  });
}

/**
 * 是否需要压缩、压到哪里（保护最近 3 个用户轮 + 最后一个完整轮）。
 * 历史预算是降成本的软目标：没有可压缩的旧消息时返回 null，原样回答（硬上限是模型输入预算）。
 */
function compactionPlan(checkpoint: CheckpointSnapshot, rows: readonly StoredMessage[], pageNumber: number, budget: number,
  force = false) {
  const over = force || estimateMessages(historyMessages(checkpoint, visibleRows(rows, pageNumber))) > budget;
  const rewrite = checkpointNeedsRewrite(checkpoint, budget);
  const cutoff = over ? selectCompactionCutoff(rows, recentUserTurns()) : null;
  return cutoff === null && !rewrite ? null : { cutoff };
}

/** 在飞消息已进入 checkpoint 覆盖范围时，只在内存里压缩一次，不落库。 */
async function compactInMemory(
  options: TrimOptions,
  pageNumber: number,
  initial: { checkpoint: CheckpointSnapshot; rows: readonly StoredMessage[] },
  force = false,
): Promise<{ checkpoint: CheckpointSnapshot; rows: readonly StoredMessage[] }> {
  const { checkpoint, rows } = initial;
  const plan = compactionPlan(checkpoint, rows, pageNumber, options.budget, force);
  if (!plan) return initial;
  const sourceRows = plan.cutoff === null ? [] : rows.filter(row => row.id <= (plan.cutoff as number));
  const sourceMessages = compactionSource(sourceRows);
  if (!sourceMessages.length && !checkpoint.checkpointText) return initial;
  const generated = await compactCheckpoint({
    priorCheckpoint: checkpoint.checkpointText,
    sourceMessages,
    targetInputBudget: options.budget,
    compactorContextLimit: options.compaction.contextWindowTokens,
    modelName: options.compaction.modelName,
    runner: options.compaction.runner,
  });
  return {
    checkpoint: {
      ...checkpoint,
      formatVersion: 2,
      checkpointText: generated.text,
      coveredFromMessageId: checkpoint.coveredFromMessageId ?? sourceRows[0]?.id ?? null,
      coveredThroughMessageId: plan.cutoff ?? checkpoint.coveredThroughMessageId,
      sourceMessageCount: checkpoint.sourceMessageCount + sourceRows.length,
      sourceHash: sourceRows.length ? rawSourceHash(sourceRows) : checkpoint.sourceHash,
      compactionModel: generated.modelName,
      canUpdate: false,
    },
    rows: plan.cutoff === null ? rows : rows.filter(row => row.id > (plan.cutoff as number)),
  };
}

/** 丢掉最老的一个完整轮（user + 其后的 assistant 消息），用于关闭压缩时的预算裁剪。 */
function dropOldestRound(rows: readonly StoredMessage[]): StoredMessage[] | null {
  if (!rows.length) return null;
  let start = 0;
  while (start < rows.length && rows[start].role !== 'user') start += 1;
  if (start >= rows.length) return [];
  let end = start + 1;
  while (end < rows.length && rows[end].role !== 'user') end += 1;
  return rows.slice(end);
}

/**
 * 组装本轮上下文；历史（checkpoint + 可见原文）超过 CHAT_HISTORY_TOKEN_BUDGET 或
 * checkpoint 超限时，每个请求最多压缩一次（保留最近 3 个用户轮原文）。压缩失败不拦用户
 * 提问，退回不压缩组装。模型上下文窗口（输入预算）是硬上限。
 *
 * 关闭 contextCompaction 时从不压缩：超出预算只丢弃最老的完整轮，保留最近能放下的部分。
 */
export async function prepareChatContext(db: Db, options: PrepareChatContextOptions): Promise<PreparedContext> {
  const { request, capabilities } = options;
  const configured = modelConfiguration();
  const outputTokens = options.outputTokens
    ?? (request.kind === 'explain' ? configured.explainOutputTokens : configured.outputTokens);
  const inputBudget = options.contextWindowTokens - outputTokens - safetyMarginTokens();
  if (inputBudget <= 0) throw new ChatContextBudgetError('模型上下文窗口不足以容纳输出与安全余量。');
  const budget = historyTokenBudget();
  const assembleOptions: AssembleOptions = {
    language: options.language,
    imageInput: capabilities.imageInput,
    inlineNearby: request.kind === 'question' && !capabilities.toolCalls,
    maxImages: configured.maxImages,
    memorySection: options.memorySection ?? '',
    extraTools: {
      write: Boolean(capabilities.memory && capabilities.toolCalls),
      recall: Boolean(capabilities.personalization && capabilities.toolCalls),
      search: Boolean(capabilities.search && capabilities.toolCalls),
    },
    screenshots: options.screenshots ?? [],
  };
  const trim: TrimOptions = {
    db, budget, modelId: options.modelId, contextLimit: options.contextWindowTokens,
    compaction: options.compaction as CompactionRuntime,
  };

  // 关闭压缩：只用原文裁剪；checkpoint 若已存在也一并使用（历史内容不丢）。
  if (!capabilities.contextCompaction) {
    const loaded = loadCheckpointSnapshot(db, options.sessionId, request.conversationId, options.currentUserMessageId);
    let checkpoint = loaded.checkpoint;
    let visible = visibleRows(loaded.rows, request.pageNumber);
    let prepared = assemble(checkpoint, visible, request, assembleOptions, inputBudget);
    while (prepared.estimatedTokens > inputBudget) {
      const next = dropOldestRound(visible);
      if (!next || next.length === visible.length) break;
      visible = next;
      prepared = assemble(checkpoint, visible, request, assembleOptions, inputBudget);
    }
    if (prepared.estimatedTokens > inputBudget && checkpoint.checkpointText) {
      checkpoint = { ...checkpoint, checkpointText: '' };
      prepared = assemble(checkpoint, visible, request, assembleOptions, inputBudget);
    }
    if (prepared.estimatedTokens > inputBudget) {
      throw new ChatContextBudgetError('当前页材料超过模型输入预算，请配置更大的上下文预算或使用可读的较小课件。');
    }
    return prepared;
  }

  const finish = (checkpoint: CheckpointSnapshot, rows: readonly StoredMessage[]): PreparedContext => {
    const prepared = assemble(checkpoint, visibleRows(rows, request.pageNumber), request, assembleOptions, inputBudget);
    if (prepared.estimatedTokens > inputBudget) {
      throw new ChatContextBudgetError('当前页材料超过模型输入预算，请配置更大的上下文预算或使用可读的较小课件。');
    }
    return prepared;
  };
  let compacted = false;
  let lastConflict: unknown;

  const force = options.forceCompaction === true;
  for (let attempt = 0; attempt < maxCompactionAttempts(); attempt += 1) {
    const loaded = loadCheckpointSnapshot(db, options.sessionId, request.conversationId, options.currentUserMessageId);
    try {
      if (!loaded.checkpoint.canUpdate) {
        const trimmed = await compactInMemory(trim, request.pageNumber, loaded, force);
        return finish(trimmed.checkpoint, trimmed.rows);
      }
      const plan = compacted ? null : compactionPlan(loaded.checkpoint, loaded.rows, request.pageNumber, budget, force);
      if (!plan) return finish(loaded.checkpoint, loaded.rows);
      await persistCompaction(trim, loaded.checkpoint, loaded.rows, plan.cutoff);
      compacted = true;
    } catch (cause) {
      if (cause instanceof ChatContextConflictError) { lastConflict = cause; continue; }
      if (cause instanceof ChatContextCompactionError) {
        console.warn('[CHAT_CONTEXT] 压缩失败，本轮不压缩历史：', cause.message);
        return finish(loaded.checkpoint, loaded.rows);
      }
      throw cause;
    }
  }
  if (!compacted) {
    throw new ChatContextConflictError(lastConflict instanceof Error
      ? `对话检查点反复变化，无法组装上下文：${lastConflict.message}`
      : '对话检查点反复变化，无法组装上下文。');
  }
  const loaded = loadCheckpointSnapshot(db, options.sessionId, request.conversationId, options.currentUserMessageId);
  return finish(loaded.checkpoint, loaded.rows);
}
