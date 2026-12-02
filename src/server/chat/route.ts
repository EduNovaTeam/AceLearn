/**
 * POST /api/chat：讲解（单次直连）与提问（AI SDK 工具循环，最多两次模型请求）。
 * 客户端断开时通过 request.signal / 响应 close 中止上游请求。
 */
import {
  consumeStream, createUIMessageStream, createUIMessageStreamResponse, isStepCount, streamText,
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
import { CONVERSATION_MISSING } from '@/server/learning/store';
import { renderMemorySection } from '@/server/memory/inject';
import { recordUserTurn } from '@/server/memory/record';
import { createMemoryTools } from '@/server/memory/tools';
import { ChatContextBudgetError, recordProviderUsage } from './compaction';
import { prepareChatContext, screenshotMarker, toModelMessages, type PreparedContext } from './context';
import { appendChatMessage, finishChatMessage, seedChatSessionFromClient, type ChatMessageStatus } from './store';
import { createReadPagesTool, type ReadPagesState } from './tools';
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
  totalUsage: PromiseLike<{ inputTokens?: number } | undefined>;
  finishReason: PromiseLike<unknown>;
}

/** 回答结束（完成、出错或客户端中断）后写回正文与最终状态，并校准 checkpoint 用量。 */
async function settleTurn(
  db: AppContext['db'],
  turn: TurnRecord,
  modelId: string,
  prepared: PreparedContext,
  result: SettleSource,
  clientAbort: AbortController,
): Promise<void> {
  const [textResult, usageResult, reasonResult] = await Promise.allSettled([result.text, result.totalUsage, result.finishReason]);
  const text = textResult.status === 'fulfilled' ? textResult.value : '';
  const usage = usageResult.status === 'fulfilled' ? usageResult.value : undefined;
  const reason = reasonResult.status === 'fulfilled' ? String(reasonResult.value) : 'error';
  const status: ChatMessageStatus = reason === 'length' || (clientAbort.signal.aborted && reason !== 'stop')
    ? 'stopped'
    : reason === 'stop' ? 'done' : 'failed';
  finishChatMessage(db, turn.answerMessageId, { text, status });
  const promptTokens = usage?.inputTokens ?? 0;
  if (promptTokens > 0) {
    try {
      recordProviderUsage(db, turn.sessionId, turn.conversationId, {
        modelName: modelId,
        promptMessages: [{ role: 'system', content: prepared.system }, ...prepared.history, { role: 'user', content: prepared.current.text }],
        promptTokens,
        throughMessageId: turn.userMessageId,
      });
    } catch (cause) {
      console.warn('[CHAT] 用量校准失败：', cause);
    }
  }
}

export function registerChatRoutes(app: Hono<AppBindings>, context: AppContext): void {
  const { db } = context;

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
    const answer = (status: ChatMessageStatus) => appendChatMessage(db, {
      sessionId: payload.sessionId, conversationId, role: 'assistant', text: '', kind: payload.kind,
      page: payload.pageNumber, requestId: payload.requestId, status,
    });

    const memoryEnabled = settings.capabilities.memory;
    // 联网搜索只在提问、本轮模型支持工具调用，且总开关与所选服务的 API Key 都就绪时作为工具提供。
    const searchOffered = payload.kind === 'question' && model.toolCalls && searchAvailable(settings.search);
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

    let prepared: PreparedContext;
    try {
      prepared = await prepareChatContext(db, {
        db,
        sessionId: payload.sessionId,
        currentUserMessageId: userMessageId,
        request: payload,
        modelId: model.modelId,
        contextWindowTokens: model.contextWindowTokens,
        language,
        capabilities: {
          imageInput: model.imageInput,
          toolCalls: model.toolCalls,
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
      });
    } catch (cause) {
      answer('failed');
      if (cause instanceof ChatContextBudgetError) return fail(cause.message, 503);
      throw cause;
    }

    const answerMessageId = answer('streaming');
    const turn: TurnRecord = { sessionId: payload.sessionId, conversationId: payload.conversationId, userMessageId, answerMessageId };
    const { system, messages } = toModelMessages(prepared);
    const activeModel = createLanguageModel(model);

    const failTurn = (cause: unknown): Response => {
      console.warn('[CHAT] model request failed before output:', cause);
      finishChatMessage(db, answerMessageId, { text: '', status: clientAbort.signal.aborted ? 'stopped' : 'failed' });
      outgoing?.off('close', onClose);
      return fail(MODEL_FAILURE, 503);
    };

    if (payload.kind === 'explain') {
      try {
        const result = streamText({
          model: activeModel,
          system,
          messages,
          maxOutputTokens: configured.explainOutputTokens,
          maxRetries: 0,
          abortSignal: signal,
          ...modelRequestOptions(model),
        });
        const stream = createUIMessageStream({
          execute: ({ writer }) => {
            // Explanations show no thinking; only chat answers keep the model's reasoning.
            writer.merge(result.toUIMessageStream({ onError: () => MODEL_FAILURE, sendReasoning: false }));
            void settleTurn(db, turn, model.modelId, prepared, result, clientAbort).catch(cause => console.warn('[CHAT] settle failed:', cause));
          },
          onError: () => MODEL_FAILURE,
        });
        return createUIMessageStreamResponse({
          stream,
          consumeSseStream: ({ stream: sse }) => consumeStream({ stream: sse, abortSignal: clientAbort.signal }),
          headers: STREAM_HEADERS,
        });
      } catch (cause) {
        return failTurn(cause);
      }
    }

    const toolState: ReadPagesState = {
      referencePage: payload.pageNumber,
      pagesBefore: settings.chat.pagesBefore,
      pagesAfter: settings.chat.pagesAfter,
      totalPages: payload.totalPages,
      pages: prepared.pageLibrary,
      budgetTokens: readPagesBudget(prepared),
    };
    const toolCalls = model.toolCalls;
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
    try {
      const result = streamText({
        model: activeModel,
        system,
        messages,
        maxOutputTokens: configured.outputTokens,
        maxRetries: 0,
        abortSignal: signal,
        ...(tools
          ? {
            tools,
            stopWhen: isStepCount(2),
            // 第二次模型请求不再提供工具：第一步可以调用工具，第二步必须直接作答。
            prepareStep: ({ stepNumber }: { stepNumber: number }) => stepNumber === 0 ? {} : { activeTools: [] },
          }
          : {}),
        ...modelRequestOptions(model),
      });
      const stream = createUIMessageStream({
        execute: ({ writer }) => {
          writer.merge(result.toUIMessageStream({ onError: () => MODEL_FAILURE, sendReasoning: true }));
          void settleTurn(db, turn, model.modelId, prepared, result, clientAbort).catch(cause => console.warn('[CHAT] settle failed:', cause));
        },
        onError: () => MODEL_FAILURE,
      });
      return createUIMessageStreamResponse({
        stream,
        consumeSseStream: ({ stream: sse }) => consumeStream({ stream: sse, abortSignal: clientAbort.signal }),
        headers: STREAM_HEADERS,
      });
    } catch (cause) {
      return failTurn(cause);
    }
  });
}
