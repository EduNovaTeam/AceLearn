/**
 * POST /api/chat：讲解与提问共用单一回答流；只有提问的首次请求提供可选工具。
 * 客户端断开时通过 request.signal / 响应 close 中止上游请求。
 */
import {
  consumeStream, createUIMessageStream, createUIMessageStreamResponse, isStepCount, streamText,
  type ModelMessage, type UIMessageChunk,
} from 'ai';
import type { Hono } from 'hono';
import { teachingRules, type PromptLanguage } from '@/lib/ai/context';
import { modelConfiguration } from '@/lib/ai/provider';
import { readRequest } from '@/lib/ai/request';
import type { ChatRequest } from '@/lib/learning/types';
import { createCompactionRunner } from '@/server/ai/complete';
import { createLanguageModel, modelRequestOptions } from '@/server/ai/model';
import type { AppBindings, AppContext } from '@/server/app';
import { envInt } from '@/server/config';
import { fail } from '@/server/http/respond';
import { ATTACHMENT_MISSING, attachmentImages } from '@/server/learning/attachments';
import { chatBranchAnchor, readBranchPath, requestExists } from '@/server/learning/branches';
import { CONVERSATION_MISSING } from '@/server/learning/store';
import { recordSectionUsage, renderMemorySection, type MemorySection } from '@/server/memory/inject';
import { recordUserTurn } from '@/server/memory/record';
import { createMemoryTools } from '@/server/memory/tools';
import { createContextBudgetReporter, promptSample, type ContextBudgetUsage } from './budget';
import { estimateMessage } from './tokens';
import { ChatContextBudgetError, ChatContextCompactionError, recordProviderUsage } from './compaction';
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

/** 续写指令：紧接被打断处继续，避免模型重写整段。 */
const CONTINUE_PROMPT = '请紧接上文继续写，从被打断的地方接着写；不要重复已经写过的内容，也不要重新开头。';

/** 一轮回答因输出上限被截断时最多续写几次（0 = 不续写，直接按截断结束）。 */
function outputContinuations(): number {
  return envInt('CHAT_OUTPUT_CONTINUATIONS', 2, 0, 5);
}

/** 续写保留本轮已取得的工具结果和页图，先预留它们与未完正文的空间，再决定保留多少历史。 */
async function continuationPrompt(options: PrepareChatContextOptions, partial: string, outputTokens: number,
  exchange: readonly ModelMessage[]) {
  // Each earlier step's visible text is already interleaved with its tool calls in exchange.
  // Only append the suffix generated after the last such step, even on a second continuation.
  let included = 0;
  let reserved = outputTokens;
  for (const message of exchange) {
    reserved += estimateMessage(message);
    if (message.role !== 'assistant') continue;
    if (typeof message.content === 'string') included += message.content.length;
    else for (const part of message.content) if (part.type === 'text') included += part.text.length;
  }
  const prefix: ModelMessage | null = included < partial.length ? { role: 'assistant', content: partial.slice(included) } : null;
  const instruction: ModelMessage = { role: 'user', content: CONTINUE_PROMPT };
  reserved += (prefix ? estimateMessage(prefix) : 0) + estimateMessage(instruction);
  if (reserved >= options.contextWindowTokens) return null;
  try {
    const prepared = await prepareChatContext(options.db, {
      ...options, forceCompaction: true, outputTokens: reserved,
      capabilities: { ...options.capabilities, toolCalls: options.capabilities.toolCalls ? 'results' : false },
    });
    const next = toModelMessages(prepared);
    next.messages.push(...exchange);
    if (prefix) next.messages.push(prefix);
    next.messages.push(instruction);
    return next;
  } catch (cause) {
    if (cause instanceof ChatContextBudgetError || cause instanceof ChatContextCompactionError) return null;
    throw cause;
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

    // Store a turn as an adjacent pair before awaiting compression. Another request can now
    // see the in-flight boundary, but cannot place newer messages between the question and answer.
    const conversationId = payload.kind === 'question' ? payload.conversationId : null;
    const { userMessageId, answerMessageId } = db.transaction(() => {
      seedChatSessionFromClient(db, payload.sessionId, payload.conversationId, payload.history);
      const branchAnchor = conversationId ? chatBranchAnchor(db, conversationId, payload.requestId) : undefined;
      const turn = {
        sessionId: payload.sessionId, conversationId, kind: payload.kind, page: payload.pageNumber,
        requestId: payload.requestId, branchAnchor,
      };
      const userMessageId = appendChatMessage(db, {
        ...turn, role: 'user', status: 'done',
        text: screenshots.length ? `${payload.input}\n${screenshotMarker(screenshots.length)}` : payload.input,
      });
      const answerMessageId = appendChatMessage(db, { ...turn, role: 'assistant', text: '', status: 'streaming' });
      return { userMessageId, answerMessageId };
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
    let memory: MemorySection | undefined;
    if (settings.capabilities.personalization) {
      try {
        memory = renderMemorySection(db, {
          query: payload.input, chatSessionId: payload.sessionId,
          personalizationEnabled: true,
        });
      } catch (cause) {
        console.warn('[MEMORY] failed to render the memory section:', cause);
      }
    }

    const contextOptions: PrepareChatContextOptions = {
      db, signal,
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
      memorySection: memory?.text,
      screenshots,
      compaction: {
        modelName: compactionModel.modelId,
        contextWindowTokens: compactionModel.contextWindowTokens,
        runner: createCompactionRunner(() => context.settings.resolve('compaction') ?? model, signal),
      },
    };
    let prepared: PreparedContext;
    try {
      prepared = await prepareChatContext(db, contextOptions);
      signal.throwIfAborted();
    } catch (cause) {
      outgoing?.off('close', onClose);
      finishChatMessage(db, answerMessageId, { text: '', status: clientAbort.signal.aborted ? 'stopped' : 'failed' });
      if (signal.aborted) return fail(MODEL_FAILURE, 503);
      if (cause instanceof ChatContextBudgetError) return fail(cause.message, 503);
      throw cause;
    }

    if (prepared.memoryIncluded && memory) recordSectionUsage(db, memory);
    const activeModel = createLanguageModel(model);
    const isQuestion = payload.kind === 'question';
    const outputTokens = isQuestion ? configured.outputTokens : configured.explainOutputTokens;
    const budgets = createContextBudgetReporter(model.contextWindowTokens);
    const pageImages = isQuestion && model.imageInput && toolCalls && payload.supportsPageImages
      && (settings.chat.imagesBefore > 0 || settings.chat.imagesAfter > 0)
      ? pageImageRegistry.createTurn(payload.requestId, signal) : undefined;
    const tools = isQuestion && toolCalls ? questionTools() : undefined;
    function questionTools() {
      const toolState: ReadPagesState = {
        referencePage: payload.pageNumber,
        pagesBefore: settings.chat.pagesBefore,
        pagesAfter: settings.chat.pagesAfter,
        totalPages: payload.totalPages,
        pages: prepared.pageLibrary,
        budgetTokens: readPagesBudget(prepared),
        images: pageImages ? { before: settings.chat.imagesBefore, after: settings.chat.imagesAfter, turn: pageImages } : undefined,
      };
      const memoryTools = createMemoryTools({
        db, callId: payload.requestId, chatSessionId: payload.sessionId, personalization: settings.capabilities.personalization,
      });
      return {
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
      };
    }
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        let text = '';
        let status: ChatMessageStatus = 'failed';
        let lastStep: { usage: ContextBudgetUsage; body: unknown } | undefined;
        try {
          // Only one start and one terminal finish belong to the answer, regardless of how
          // many model requests it takes. Consume serially so a slow reader never sees interleaving.
          writer.write({ type: 'start' });
          pageImages?.attach(writer);
          budgets.attach(writer);
          budgets.initial(prepared.estimatedTokens);
          const limit = outputContinuations();
          let prompt = toModelMessages(prepared);
          let exchange: ModelMessage[] = [];
          for (let attempt = 0; ; attempt++) {
            signal.throwIfAborted();
            const { system, messages } = prompt;
            let lastInput = messages;
            const result = streamText({
              model: activeModel, system, messages, maxOutputTokens: outputTokens, maxRetries: 0, abortSignal: signal,
              // The SDK omits the wire body by default. Only its estimate and fingerprint are persisted.
              include: { requestBody: true },
              ...(attempt === 0 && tools ? { tools, stopWhen: isStepCount(maxAgentRounds) } : {}),
              prepareStep: ({ messages: stepMessages, stepNumber }) => {
                const next = stepNumber > 0 && pageImages ? pageImages.withImages(stepMessages) : stepMessages;
                lastInput = next;
                if (attempt === 0 && tools && stepNumber + 1 >= maxAgentRounds) {
                  const answerRules = teachingRules('question', language, 'results', { search: searchOffered });
                  budgets.prompt(answerRules, next);
                  return { activeTools: [], system: answerRules, messages: next };
                }
                budgets.prompt(system, next);
                return { messages: next };
              },
              onStepEnd: step => {
                lastStep = { usage: step.usage, body: step.request.body };
                budgets.step(step.usage, step.content.filter(part => part.type !== 'tool-result'), step.request.body);
              },
              ...modelRequestOptions(model),
            });
            let finish: Extract<UIMessageChunk, { type: 'finish' }> | undefined;
            for await (const part of result.toUIMessageStream({ sendStart: false, sendReasoning: isQuestion, onError: () => MODEL_FAILURE })) {
              if (part.type === 'finish') { finish = part; continue; }
              // The SDK rejects result.text on abort. Persist precisely the deltas already forwarded.
              if (part.type === 'text-delta') text += part.delta;
              writer.write(part);
              if (part.type === 'abort' || part.type === 'error') return;
            }
            if (!finish) throw new Error(MODEL_FAILURE);
            if (finish.finishReason === 'length' && attempt < limit) {
              // AI SDK 在每步附加前一轮的 assistant/tool 消息；只截取一次，避免二次续写重复追加。
              if (attempt === 0) exchange = lastInput.slice(messages.length);
              const next = await continuationPrompt(contextOptions, text, outputTokens, exchange);
              if (next) { prompt = next; continue; }
            }
            status = finish.finishReason === 'stop' ? 'done' : finish.finishReason === 'length' ? 'stopped' : 'failed';
            writer.write(finish);
            break;
          }
        } finally {
          pageImages?.dispose();
          outgoing?.off('close', onClose);
          if (clientAbort.signal.aborted && status !== 'done') status = 'stopped';
          finishChatMessage(db, answerMessageId, { text, status });
          if (lastStep && status === 'done') {
            try {
              const sample = promptSample(lastStep.usage, lastStep.body);
              if (sample) recordProviderUsage(db, payload.sessionId, payload.conversationId, {
                ...sample, modelName: model.modelId, throughMessageId: userMessageId,
              });
            } catch (cause) {
              console.warn('[CHAT] 用量校准失败：', cause);
            }
          }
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
