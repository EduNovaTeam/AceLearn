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
  recentUserTurns,
  safetyMarginTokens,
  selectCompactionCutoff,
  type CheckpointSnapshot,
  type CompactionRunner,
  type HistoryRow,
  type LoadedCheckpoint,
  type PromptSourceMessage,
} from './compaction';
import { DEFAULT_IMAGE_TOKENS, estimateMessage, estimateMessages, estimateText, truncateToTokens } from './tokens';

/** 单页送入模型的文字上限（前后页各 8000 字符，与请求校验一致）。 */
export const PAGE_TEXT_LIMIT = 8000;

export interface ChatCapabilities {
  imageInput: boolean;
  /** results：保留已经读取的材料，但这一轮不能再发起调用。 */
  toolCalls: boolean | 'results';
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
  memoryIncluded: boolean;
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
  signal?: AbortSignal;
}

function statusLabel(status: string | undefined): string {
  if (status === 'stopped') return '已停止，回答未完成';
  if (status === 'failed') return '失败，回答未完成';
  return '已完成';
}

interface HistoryMessage extends PromptSourceMessage { tokens: number }

function historyMessage(row: HistoryRow): HistoryMessage {
  const { page, text } = row.parsed;
  const label = page ? `【第 ${page} 页；${statusLabel(row.status)}】` : `【${statusLabel(row.status)}】`;
  const content = `${label}\n${text}`;
  return { role: row.role, content, tokens: estimateMessage({ role: row.role, content }) };
}

function materialBlock(pageNumber: number, text: string, imageIndex: number | null, available = Infinity, textLimit = Infinity): string {
  const marker = imageIndex === null ? '' : `\n【图片 ${imageIndex}】`;
  const empty = imageIndex === null ? '本页无可提取文字（未附截图）。' : '本页无可提取文字，请依据页面图片。';
  const header = `【课件材料：第 ${pageNumber} 页】${marker}\n`;
  const content = text.trim();
  if (!content) return header + empty;
  if (available === Infinity) return header + content;
  const clipped = truncateToTokens(content, Math.min(textLimit, available - estimateText(`\n\n${header}`)));
  return clipped ? header + clipped : '';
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

/** 从实际保留的原文尾部找同页连续段。已压缩或裁剪段首时，本轮重发材料。 */
function pageRunStart(rows: readonly HistoryRow[], start: number, page: number, covered: boolean): number | null {
  let first: number | null = null;
  for (let index = rows.length - 1; index >= start; index -= 1) {
    const row = rows[index];
    if (row.role !== 'user') continue;
    if (row.parsed.page !== page) return first;
    first = index;
  }
  return covered || start > 0 ? null : first;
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

interface RequiredTurn {
  system: string;
  prefix: string[];
  material: string;
  suffix: string[];
  text: string;
  pageImage: string | null;
  extraImages: string[];
  tokens: number;
}

/** 历史与邻页共用本轮必需内容之外的空间。截图编号只计真正发送的页图。 */
function requiredTurn(options: PrepareChatContextOptions, inputBudget: number): RequiredTurn {
  const { request, capabilities, language } = options;
  const { imageInput, toolCalls } = capabilities;
  const system = teachingRules(request.kind, language, toolCalls, {
    write: capabilities.memory, recall: capabilities.personalization, search: capabilities.search,
  });
  const pageImage = imageInput ? request.currentPage.image ?? null : null;
  const material = materialBlock(request.pageNumber, request.currentPage.text, pageImage ? 1 : null);
  const memory = options.memorySection?.trim();
  const prefix: string[] = [];
  const suffix: string[] = [];
  const screenshots = request.kind === 'question' ? options.screenshots ?? [] : [];
  const extraImages = imageInput ? [...screenshots] : [];
  if (screenshots.length) {
    const indexes = extraImages.map((_, index) => index + (pageImage ? 2 : 1));
    suffix.push(screenshotBlock(screenshots.length, indexes));
  }
  if (language === 'en') suffix.push('[Respond in English.]');
  suffix.push(request.input);
  let text = [material, ...suffix].join('\n\n');
  let tokens = estimateMessages([
    { role: 'system', content: system }, { role: 'user', content: [{ type: 'text', text }] },
  ]) + ((pageImage ? 1 : 0) + extraImages.length) * DEFAULT_IMAGE_TOKENS;
  // 画像是带边界的完整段落，放不下就不注入，不能截断边界或挤掉本轮问题。
  if (memory && tokens + estimateText(`${memory}\n\n`) <= inputBudget) {
    prefix.push(memory);
    const combined = `${memory}\n\n${text}`;
    tokens += estimateText(combined) - estimateText(text);
    text = combined;
  }
  return { system, prefix, material, suffix, text, pageImage, extraImages, tokens };
}

/** 无工具提问优先内联最近的页；讲解保持页码顺序。标签、分隔符和图片都占用窗口。 */
function nearbyMaterials(
  request: ChatRequest, nearby: ChatRequest['nearbyPages'], imageInput: boolean, maxImages: number, initialImages: number, remaining: number,
): { blocks: string[]; images: string[] } {
  const page = request.pageNumber;
  const explain = request.kind === 'explain';
  nearby.sort((left, right) => {
    const distance = explain ? 0 : Math.abs(left.pageNumber - page) - Math.abs(right.pageNumber - page);
    return distance || left.pageNumber - right.pageNumber;
  });
  const blocks: string[] = [];
  const images: string[] = [];
  let textBudget = explain ? Infinity : envInt('AGENT_READ_PAGES_TOKEN_BUDGET', 12_000, 0, 200_000);
  for (const item of nearby) {
    if (remaining <= 0 || textBudget <= 0) break;
    const text = item.text.trim();
    if (!text && !explain) continue;
    const imageCount = initialImages + images.length;
    const image = explain && imageInput && !text && imageCount < maxImages ? item.image : undefined;
    const block = materialBlock(item.pageNumber, text, image ? imageCount + 1 : null, remaining, textBudget);
    if (!block) break;
    const cost = estimateText(`\n\n${block}`) + (image ? DEFAULT_IMAGE_TOKENS : 0);
    if (cost > remaining) continue;
    blocks.push(block);
    if (image) images.push(image);
    remaining -= cost;
    if (!explain) textBudget -= estimateText(text);
  }
  return { blocks, images };
}

/** 按轮从后往前装入；没有摘要也能从所有可见原文中取最近的完整后缀。 */
function fitHistory(rows: readonly HistoryRow[], messages: readonly HistoryMessage[], available: number) {
  let start = rows.length;
  let used = 0;
  while (start > 0) {
    let index = start;
    let first = rows[start - 1].turnStartId;
    let cost = 0;
    do {
      index -= 1;
      first = Math.min(first, rows[index].turnStartId);
      cost += messages[index].tokens;
    } while (index > 0 && rows[index - 1].id >= first);
    if (used + cost > available) break;
    start = index;
    used += cost;
  }
  return { start, used };
}

function assemble(
  options: PrepareChatContextOptions, turn: RequiredTurn, inputBudget: number, maxImages: number,
  checkpoint: CheckpointSnapshot, rows: readonly HistoryRow[], messages: readonly HistoryMessage[],
): PreparedContext {
  const { request, capabilities } = options;
  const { start, used } = fitHistory(rows, messages, inputBudget - turn.tokens);
  let estimatedTokens = turn.tokens + used;
  const history: HistoryEntry[] = [];
  let coveredThroughMessageId: number | null = null;
  if (start === 0 && checkpoint.checkpointText) {
    const text = checkpointPrefix(checkpoint.checkpointText);
    const cost = estimateMessage({ role: 'user', content: text });
    if (estimatedTokens + cost <= inputBudget) {
      history.push({ role: 'user', text });
      coveredThroughMessageId = checkpoint.coveredThroughMessageId;
      estimatedTokens += cost;
    }
  }
  const page = request.pageNumber;
  const runStart = pageRunStart(rows, start, page, checkpoint.coveredThroughMessageId !== null);
  let currentImage = turn.pageImage;
  let material = turn.material;
  let text = turn.text;
  for (let index = start; index < messages.length; index += 1) {
    const { role, content } = messages[index];
    if (index === runStart) {
      const moved = `${material}\n${content}`;
      const reference = `【当前引用：第 ${page} 页（课件内容见上文第 ${page} 页材料）】`;
      const current = [...turn.prefix, reference, ...turn.suffix].join('\n\n');
      // 前移时，带图历史从纯文字变为一个 text 块和一张图；图片本身已预留。
      const movedCost = estimateMessage({ role, content: currentImage ? [{ type: 'text', text: moved }] : moved });
      const delta = movedCost - messages[index].tokens + estimateText(current) - estimateText(text);
      if (estimatedTokens + delta <= inputBudget) {
        history.push({ role, text: moved, ...(currentImage ? { image: currentImage } : {}) });
        currentImage = null;
        material = reference;
        text = current;
        estimatedTokens += delta;
        continue;
      }
    }
    history.push({ role, text: content });
  }
  const extraImages = turn.extraImages;
  const nearby = request.nearbyPages.filter(item => item.pageNumber !== page && item.pageNumber <= request.totalPages
    && Math.abs(item.pageNumber - page) <= CHAT_LIMITS.contextPages.max);
  const pageLibrary = new Map<number, string>();
  for (const item of nearby) pageLibrary.set(item.pageNumber, item.text.slice(0, PAGE_TEXT_LIMIT));
  if (nearby.length && (request.kind === 'explain' || !capabilities.toolCalls)) {
    const { blocks, images } = nearbyMaterials(request, nearby, capabilities.imageInput, maxImages, turn.pageImage ? 1 : 0,
      inputBudget - estimatedTokens);
    if (blocks.length) {
      const withNearby = [...turn.prefix, material, ...blocks, ...turn.suffix].join('\n\n');
      estimatedTokens += estimateText(withNearby) - estimateText(text) + images.length * DEFAULT_IMAGE_TOKENS;
      text = withNearby;
      extraImages.push(...images);
    }
  }
  return {
    system: turn.system, history, current: { text, image: currentImage, extraImages }, pageLibrary,
    memoryIncluded: turn.prefix.length !== 0,
    estimatedTokens, inputBudget, checkpointVersion: checkpoint.version, coveredThroughMessageId,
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

/** 历史软上限不能超过本轮剩余窗口；摘要还要给保护轮和摘要外框留出空间。 */
function compactionPlan(loaded: LoadedCheckpoint, messages: readonly HistoryMessage[], available: number, force: boolean) {
  const { checkpoint, rows, pendingFrom } = loaded;
  const budget = Math.min(historyTokenBudget(), available);
  const priorCost = checkpoint.checkpointText
    ? estimateMessage({ role: 'user', content: checkpointPrefix(checkpoint.checkpointText) }) : 0;
  const rawCost = messages.reduce((sum, message) => sum + message.tokens, 0);
  const cutoff = force || rawCost + priorCost > budget ? selectCompactionCutoff(rows, recentUserTurns(), pendingFrom) : null;
  if (cutoff === null && !checkpoint.checkpointText) return null;
  const count = cutoff === null ? 0 : rows.findIndex(row => row.id === cutoff) + 1;
  let retainedCost = rawCost;
  for (let index = 0; index < count; index += 1) retainedCost -= messages[index].tokens;
  const wrapper = estimateMessage({ role: 'user', content: checkpointPrefix('') });
  const remainingTokens = available - retainedCost - wrapper;
  if (remainingTokens <= 0 || (!count && !checkpointNeedsRewrite(checkpoint, budget, remainingTokens))) return null;
  return { count, budget, remainingTokens, targetThrough: cutoff ?? checkpoint.coveredThroughMessageId };
}

/** 每次先预留必需材料；用可见原文规划一次压缩，写入竞争时重新读取并规划。 */
export async function prepareChatContext(db: Db, options: PrepareChatContextOptions): Promise<PreparedContext> {
  const { request, capabilities, signal } = options;
  signal?.throwIfAborted();
  const configured = modelConfiguration();
  const outputTokens = options.outputTokens
    ?? (request.kind === 'explain' ? configured.explainOutputTokens : configured.outputTokens);
  const inputBudget = options.contextWindowTokens - outputTokens - safetyMarginTokens();
  if (inputBudget <= 0) throw new ChatContextBudgetError('模型上下文窗口不足以容纳输出与安全余量。');
  const turn = requiredTurn(options, inputBudget);
  const available = inputBudget - turn.tokens;
  if (available < 0) {
    throw new ChatContextBudgetError('当前页材料超过模型输入预算，请配置更大的上下文预算或使用可读的较小课件。');
  }
  const load = () => loadCheckpointSnapshot(db, options.sessionId, request.conversationId, options.currentUserMessageId, {
    pageNumber: request.pageNumber, rawOnly: !capabilities.contextCompaction,
  });
  const finish = ({ checkpoint, rows }: LoadedCheckpoint, messages = rows.map(historyMessage)) =>
    assemble(options, turn, inputBudget, configured.maxImages, checkpoint, rows, messages);
  const force = options.forceCompaction === true;
  let lastConflict: unknown;
  const attempts = maxCompactionAttempts();
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const loaded = load();
    const { checkpoint, rows } = loaded;
    const messages = rows.map(historyMessage);
    const plan = capabilities.contextCompaction && compactionPlan(loaded, messages, available, force);
    if (!plan) return finish(loaded, messages);
    if (plan.targetThrough === null) throw new ChatContextBudgetError('没有可写入检查点的原文区间。');
    try {
      if (!options.compaction) throw new ChatContextCompactionError('尚未配置用于上下文压缩的模型。');
      const generated = await compactCheckpoint({
        priorCheckpoint: checkpoint.checkpointText,
        sourceMessages: messages.slice(0, plan.count),
        targetInputBudget: plan.budget,
        remainingTokens: plan.remainingTokens,
        compactorContextLimit: options.compaction.contextWindowTokens,
        modelName: options.compaction.modelName,
        runner: options.compaction.runner,
        signal,
      });
      signal?.throwIfAborted();
      if (!checkpoint.canUpdate) {
        // 较新的请求已推进检查点，本次只在内存里压缩，不回退持久化游标。
        return finish({
          ...loaded,
          checkpoint: { ...checkpoint, checkpointText: generated.text, coveredThroughMessageId: plan.targetThrough },
          rows: rows.slice(plan.count),
        }, messages.slice(plan.count));
      }
      commitCheckpoint(db, {
        checkpoint, currentUserMessageId: options.currentUserMessageId, pageNumber: request.pageNumber,
        sourceRows: rows.slice(0, plan.count), targetThrough: plan.targetThrough, generated,
        targetModel: options.modelId, targetContextLimit: options.contextWindowTokens,
      });
      return finish(load());
    } catch (cause) {
      signal?.throwIfAborted();
      if (cause instanceof ChatContextConflictError) { lastConflict = cause; continue; }
      if (!force && cause instanceof ChatContextCompactionError) {
        console.warn('[CHAT_CONTEXT] 压缩失败，本轮不压缩历史：', cause.message);
        return finish(load());
      }
      throw cause;
    }
  }
  throw new ChatContextConflictError(lastConflict instanceof Error
    ? `对话检查点反复变化，无法组装上下文：${lastConflict.message}`
    : '对话检查点反复变化，无法组装上下文。');
}
