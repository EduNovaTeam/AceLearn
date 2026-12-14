/**
 * POST /api/chat：讲解（单次直连）与提问（AI SDK 工具循环，最后一轮只回答）。
 * 客户端断开时通过 request.signal / 响应 close 中止上游请求。
 */
import {
  consumeStream, createUIMessageStream, createUIMessageStreamResponse, isStepCount, streamText,
  type ModelMessage,
} from 'ai';
import type { Hono } from 'hono';
import type { PromptLanguage } from '@/lib/ai/context';
import { modelConfiguration } from '@/lib/ai/provider';
import { readRequest } from '@/lib/ai/request';
import type { ChatRequest } from '@/lib/learning/types';
import { createCompactionRunner } from '@/server/ai/complete';
import { createLanguageModel, modelRequestOptions } from '@/server/ai/model';
import type { AppBindings, AppContext } from '@/server/app';
import { envInt } from '@/server/config';
import { fail } from '@/server/http/respond';
import { ATTACHMENT_MISSING, attachmentImages } from '@/server/learning/attachments';
import { ensureChatRequestInBranch, readBranchPath, requestExists } from '@/server/learning/branches';
import { CONVERSATION_MISSING } from '@/server/learning/store';
import { renderMemorySection } from '@/server/memory/inject';
import { recordUserTurn } from '@/server/memory/record';
import { createMemoryTools } from '@/server/memory/tools';
import { createContextBudgetReporter } from './budget';
import { ChatContextBudgetError, recordProviderUsage } from './compaction';
import {
  prepareChatContext, screenshotMarker, toModelMessages, type PrepareChatContextOptions, type PreparedContext,
} from './context';
import { appendChatMessage, finishChatMessage, seedChatSessionFromClient, type ChatMessageStatus } from './store';
import { createReadPagesTool, type ReadPagesState } from './tools';
import { PageImageRegistry } from './page-images';
import { createWebSearchTool, searchAvailable } from './web-search';

const MODEL_FAILURE = '模型请求失败或超时，请检查模型配置和网络后再次提问。';
const MODEL_NOT_CONFIGURED = '尚未配置模型，请在「设置 → 模型」中填写接口地址、API Key 和模型。';
const SESSION_MISSING = '会话不存在或已被删除。';
const STREAM_HEADERS = { 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' };

/** read_pages 可用的 token 预算：不超过上限，且给第二次模型请求留出输入余量。 */
function readPagesBudget(prepared: PreparedContext): number {
  const cap = envInt('AGENT_READ_PAGES_TOKEN_BUDGET', 12_000, 0, 200_000);
  return Math.max(0, Math.min(cap, prepared.inputBudget - prepared.estimatedTokens - 1024));
}

function promptLanguage(header: string | undefined): PromptLanguage {
  return (header ?? '').trim().toLowerCase().startsWith('en') ? 'en' : 'zh';
}

interface TurnRecord { sessionId: string; conversationId: string; userMessageId: number; answerMessageId: number }

interface SettleSource {
  text: PromiseLike<string>;
  totalUsage: PromiseLike<{ inputTokens?: number; outputTokens?: number } | undefined>;
  finishReason: PromiseLike<unknown>;
}

/** 本轮（含被打断后的续写）累计的正文与用量。 */
interface AnswerTotals { text: string; promptTokens: number; completionTokens: number; reason: string }

/** 续写指令：紧接被打断处继续，避免模型重写整段。 */
const CONTINUE_PROMPT = '请紧接上文继续写，从被打断的地方接着写；不要重复已经写过的内容，也不要重新开头。';

/** 一轮回答因输出上限被截断时最多续写几次（0 = 不续写，直接按截断结束）。 */
function outputContinuations(): number {
  return envInt('CHAT_OUTPUT_CONTINUATIONS', 2, 0, 5);
}

/** 把一次模型请求的正文与用量并入本轮累计。 */
async function addAttempt(totals: AnswerTotals, result: SettleSource): Promise<void> {
  const [text, usage, reason] = await Promise.allSettled([result.text, result.totalUsage, result.finishReason]);
  if (text.status === 'fulfilled') totals.text += text.value;
  if (usage.status === 'fulfilled' && usage.value) {
    totals.promptTokens += usage.value.inputTokens ?? 0;
    totals.completionTokens += usage.value.outputTokens ?? 0;
  }
  totals.reason = reason.status === 'fulfilled' ? String(reason.value) : 'error';
}

/** 续写的请求：先强制压缩一次历史（被输出上限截断通常是上下文吃满），再把已写出的正文作为 assistant 前缀重发。 */
async function continuationPrompt(db: AppContext['db'], options: PrepareChatContextOptions,
  partial: string): Promise<{ system: string; messages: ModelMessage[] } | null> {
  try {
    const compacted = await prepareChatContext(db, { ...options, forceCompaction: true });
    const { system, messages } = toModelMessages(compacted);
    return { system, messages: [...messages, { role: 'assistant', content: partial }, { role: 'user', content: CONTINUE_PROMPT }] };
  } catch (cause) {
    console.warn('[CHAT] 压缩后仍无法续写，本轮按截断结束：', cause);
    return null;
  }
}

/** 回答结束（完成、出错、客户端中断或续写次数用尽）后写回正文与最终状态，并校准 checkpoint 用量。 */
async function settleAnswer(
  db: AppContext['db'],
  turn: TurnRecord,
  modelId: string,
  prepared: PreparedContext,
  totals: AnswerTotals,
  clientAbort: AbortController,
): Promise<void> {
  const status: ChatMessageStatus = totals.reason === 'length' || (clientAbort.signal.aborted && totals.reason !== 'stop')
    ? 'stopped'
    : totals.reason === 'stop' ? 'done' : 'failed';
  finishChatMessage(db, turn.answerMessageId, { text: totals.text, status });
  if (totals.promptTokens > 0) {
    try {
      recordProviderUsage(db, turn.sessionId, turn.conversationId, {
        modelName: modelId,
        promptMessages: [{ role: 'system', content: prepared.system }, ...prepared.history, { role: 'user', content: prepared.current.text }],
        promptTokens: totals.promptTokens,
        throughMessageId: turn.userMessageId,
      });
    } catch (cause) {
      console.warn('[CHAT] 用量校准失败：', cause);
    }
  }
}

export function registerChatRoutes(app: Hono<AppBindings>, context: AppContext): void {
  const { db } = context;
  const pageImageRegistry = new PageImageRegistry();
  pageImageRegistry.register(app);

  app.post('/api/chat', async (c) => {
    let payload: ChatRequest;
    try { payload = await readRequest(c.req.raw); } catch (cause) {
      return fail(cause instanceof Error ? cause.message : '请求无效。', 400);
    }

    const settings = context.settings.get();
    const model = context.settings.resolve(payload.kind);
    if (!model) return fail(MODEL_NOT_CONFIGURED, 409);
    // resolve 已把未配置的功能模型回退到默认模型；默认模型也未填写时（提问另选了可用的模型），压缩沿用本轮模型。
    const compactionModel = context.settings.resolve('compaction') ?? model;
    if (!db.get('SELECT 1 FROM sessions WHERE id = ?', [payload.sessionId])) return fail(SESSION_MISSING, 404);
    if (!db.get('SELECT 1 FROM conversations WHERE id = ? AND session_id = ?', [payload.conversationId, payload.sessionId])) {
      return fail(CONVERSATION_MISSING, 404);
    }
    if (payload.kind === 'question') {
      const selected = readBranchPath(db, payload.conversationId);
      if (selected && requestExists(db, payload.conversationId, payload.requestId) && !selected.includes(payload.requestId)) {
        return fail('消息内容无效。', 409);
      }
    }
    // 截图在提问前已上传到本会话；只随这一轮发送，模型上下文里的提问原文只留一句「附截图 n 张」。
    const screenshots = payload.attachments?.length
      ? attachmentImages(db, context.dataDir, payload.sessionId, payload.attachments)
      : [];
    if (!screenshots) return fail(ATTACHMENT_MISSING, 404);

    const outgoing = c.env?.outgoing;
    const clientAbort = new AbortController();
    const onClose = () => { if (!outgoing || !outgoing.writableEnded) clientAbort.abort(); };
    outgoing?.once('close', onClose);
    c.req.raw.signal.addEventListener('abort', () => clientAbort.abort(), { once: true });
    const configured = modelConfiguration();
    const signal = AbortSignal.any([clientAbort.signal, AbortSignal.timeout(configured.timeoutMs)]);
    const language = promptLanguage(c.req.header('accept-language'));

    seedChatSessionFromClient(db, payload.sessionId, payload.conversationId, payload.history);
    // 提问属于本对话；讲解属于整个会话，各对话共享。
    const conversationId = payload.kind === 'question' ? payload.conversationId : null;
    const userMessageId = appendChatMessage(db, {
      sessionId: payload.sessionId, conversationId, role: 'user', kind: payload.kind, page: payload.pageNumber, requestId: payload.requestId,
      text: screenshots.length ? `${payload.input}\n${screenshotMarker(screenshots.length)}` : payload.input, status: 'done',
    });
    // 直接调用 /api/chat 的新提问：对话已有分支树时挂到当前叶，后续轮次的模型历史才能包含这一轮。
    if (payload.kind === 'question') ensureChatRequestInBranch(db, payload.sessionId, payload.conversationId, payload.requestId);
    const answer = (status: ChatMessageStatus) => appendChatMessage(db, {
      sessionId: payload.sessionId, conversationId, role: 'assistant', text: '', kind: payload.kind,
      page: payload.pageNumber, requestId: payload.requestId, status,
    });

    const memoryEnabled = settings.capabilities.memory;
    // 本次提问沿用同一份预算。只有一轮时走无工具路径，直接附带邻页文字。
    const { maxAgentRounds } = settings.chat;
    const toolCalls = model.toolCalls && maxAgentRounds > 1;
    const searchOffered = payload.kind === 'question' && toolCalls && searchAvailable(settings.search);
    // Only questions are learning events; 「讲解本页」 clicks say nothing about the learner.
    if (memoryEnabled && payload.kind === 'question') {
      try {
        recordUserTurn(db, {
          chatSessionId: payload.sessionId, messageId: userMessageId, text: payload.input, memoryEnabled,
        });
        context.memoryWorker?.wake();
      } catch (cause) {
        console.warn('[MEMORY] failed to record the user turn:', cause);
      }
    }
    let memorySection = '';
    if (settings.capabilities.personalization) {
      try {
        memorySection = renderMemorySection(db, {
          query: payload.input, chatSessionId: payload.sessionId,
          personalizationEnabled: true,
        });
      } catch (cause) {
        console.warn('[MEMORY] failed to render the memory section:', cause);
      }
    }

    const contextOptions: PrepareChatContextOptions = {
      db,
      sessionId: payload.sessionId,
      currentUserMessageId: userMessageId,
      request: payload,
      modelId: model.modelId,
      contextWindowTokens: model.contextWindowTokens,
      language,
      capabilities: {
        imageInput: model.imageInput,
        toolCalls,
        contextCompaction: settings.capabilities.contextCompaction,
        memory: memoryEnabled,
        personalization: settings.capabilities.personalization,
        search: searchOffered,
      },
      memorySection,
      screenshots,
      compaction: {
        modelName: compactionModel.modelId,
        contextWindowTokens: compactionModel.contextWindowTokens,
        runner: createCompactionRunner(() => context.settings.resolve('compaction') ?? model),
      },
    };
    let prepared: PreparedContext;
    try {
      prepared = await prepareChatContext(db, contextOptions);
    } catch (cause) {
      answer('failed');
      if (cause instanceof ChatContextBudgetError) return fail(cause.message, 503);
      throw cause;
    }

    const answerMessageId = answer('streaming');
    const turn: TurnRecord = { sessionId: payload.sessionId, conversationId: payload.conversationId, userMessageId, answerMessageId };
    const { system, messages } = toModelMessages(prepared);
    const activeModel = createLanguageModel(model);
    // 界面圆环用：最后一次模型请求的上下文占用，不是累计用量（累计用量仍由 settleAnswer 校准）。
    const budgets = createContextBudgetReporter(model.contextWindowTokens);
    const pageImages = payload.kind === 'question' && model.imageInput && toolCalls && payload.supportsPageImages
      && (settings.chat.imagesBefore > 0 || settings.chat.imagesAfter > 0)
      ? pageImageRegistry.createTurn(payload.requestId, signal) : undefined;

    const failTurn = (cause: unknown): Response => {
      console.warn('[CHAT] model request failed before output:', cause);
      finishChatMessage(db, answerMessageId, { text: '', status: clientAbort.signal.aborted ? 'stopped' : 'failed' });
      pageImages?.dispose();
      outgoing?.off('close', onClose);
      return fail(MODEL_FAILURE, 503);
    };

    if (payload.kind === 'explain') {
      let first;
      try {
        first = streamText({
          model: activeModel,
          system,
          messages,
          maxOutputTokens: configured.explainOutputTokens,
          maxRetries: 0,
          abortSignal: signal,
          prepareStep: ({ messages: stepMessages }) => {
            budgets.prompt(system, stepMessages);
            return {};
          },
          onStepEnd: step => budgets.step(step.usage, step.content.filter(part => part.type !== 'tool-result'), step.request.body),
          ...modelRequestOptions(model),
        });
      } catch (cause) {
        return failTurn(cause);
      }
      const stream = createUIMessageStream({
        execute: async ({ writer }) => {
          budgets.attach(writer);
          budgets.initial(prepared.estimatedTokens);
          const totals: AnswerTotals = { text: '', promptTokens: 0, completionTokens: 0, reason: 'error' };
          try {
            let result = first;
            for (let attempt = 0; ; attempt += 1) {
              // Explanations show no thinking; only chat answers keep the model's reasoning.
              writer.merge(result.toUIMessageStream({ onError: () => MODEL_FAILURE, sendReasoning: false }));
              await addAttempt(totals, result);
              if (totals.reason !== 'length' || attempt >= outputContinuations()) break;
              const next = await continuationPrompt(db, contextOptions, totals.text);
              if (!next) break;
              result = streamText({
                model: activeModel,
                system: next.system,
                messages: next.messages,
                maxOutputTokens: configured.explainOutputTokens,
                maxRetries: 0,
                abortSignal: signal,
                prepareStep: ({ messages: stepMessages }) => {
                  budgets.prompt(next.system, stepMessages);
                  return {};
                },
                onStepEnd: step => budgets.step(step.usage, step.content.filter(part => part.type !== 'tool-result'), step.request.body),
                ...modelRequestOptions(model),
              });
            }
          } finally {
            await settleAnswer(db, turn, model.modelId, prepared, totals, clientAbort);
          }
        },
        onError: () => MODEL_FAILURE,
      });
      return createUIMessageStreamResponse({
        stream,
        consumeSseStream: ({ stream: sse }) => consumeStream({ stream: sse, abortSignal: clientAbort.signal }),
        headers: STREAM_HEADERS,
      });
    }

    const toolState: ReadPagesState = {
      referencePage: payload.pageNumber,
      pagesBefore: settings.chat.pagesBefore,
      pagesAfter: settings.chat.pagesAfter,
      totalPages: payload.totalPages,
      pages: prepared.pageLibrary,
      budgetTokens: readPagesBudget(prepared),
      images: pageImages ? { before: settings.chat.imagesBefore, after: settings.chat.imagesAfter, turn: pageImages } : undefined,
    };
    const memoryTools = createMemoryTools({ db, callId: payload.requestId, chatSessionId: payload.sessionId });
    const tools = toolCalls
      ? {
        read_pages: createReadPagesTool(toolState, language),
        ...(settings.capabilities.memory
          ? {
            memory_save: memoryTools.memory_save,
            memory_update: memoryTools.memory_update,
            memory_forget: memoryTools.memory_forget,
            profile_remember: memoryTools.profile_remember,
            profile_forget: memoryTools.profile_forget,
          }
          : {}),
        ...(settings.capabilities.personalization
          ? { memory_recall: memoryTools.memory_recall, profile_recall: memoryTools.profile_recall }
          : {}),
        ...(searchOffered
          ? { web_search: createWebSearchTool(settings.search, signal, language) }
          : {}),
      }
      : undefined;
    let first;
    try {
      first = streamText({
        model: activeModel,
        system,
        messages,
        maxOutputTokens: configured.outputTokens,
        maxRetries: 0,
        abortSignal: signal,
        prepareStep: ({ messages: stepMessages, stepNumber }) => {
          const nextMessages = stepNumber > 0 && pageImages ? pageImages.withImages(stepMessages) : stepMessages;
          budgets.prompt(system, nextMessages);
          // 中间轮仍可读页和调用其他工具；最后一轮只用已有结果回答。
          if (stepNumber + 1 >= maxAgentRounds) return { activeTools: [], messages: nextMessages };
          return { messages: nextMessages };
        },
        onStepEnd: step => budgets.step(step.usage, step.content.filter(part => part.type !== 'tool-result'), step.request.body),
        ...(tools ? { tools, stopWhen: isStepCount(maxAgentRounds) } : {}),
        ...modelRequestOptions(model),
      });
    } catch (cause) {
      return failTurn(cause);
    }
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        pageImages?.attach(writer);
        budgets.attach(writer);
        budgets.initial(prepared.estimatedTokens);
        const totals: AnswerTotals = { text: '', promptTokens: 0, completionTokens: 0, reason: 'error' };
        try {
          let result = first;
          for (let attempt = 0; ; attempt += 1) {
            writer.merge(result.toUIMessageStream({ onError: () => MODEL_FAILURE, sendReasoning: true }));
            await addAttempt(totals, result);
            if (totals.reason !== 'length' || attempt >= outputContinuations()) break;
            const next = await continuationPrompt(db, contextOptions, totals.text);
            if (!next) break;
            // 续写不再提供工具：模型接着把回答写完。
            result = streamText({
              model: activeModel,
              system: next.system,
              messages: next.messages,
              maxOutputTokens: configured.outputTokens,
              maxRetries: 0,
              abortSignal: signal,
              prepareStep: ({ messages: stepMessages }) => {
                budgets.prompt(next.system, stepMessages);
                return {};
              },
              onStepEnd: step => budgets.step(step.usage, step.content.filter(part => part.type !== 'tool-result'), step.request.body),
              ...modelRequestOptions(model),
            });
          }
        } finally {
          pageImages?.dispose();
          outgoing?.off('close', onClose);
          await settleAnswer(db, turn, model.modelId, prepared, totals, clientAbort);
        }
      },
      onError: () => MODEL_FAILURE,
    });
    return createUIMessageStreamResponse({
      stream,
      consumeSseStream: ({ stream: sse }) => consumeStream({ stream: sse, abortSignal: clientAbort.signal }),
      headers: STREAM_HEADERS,
    });
  });
}
