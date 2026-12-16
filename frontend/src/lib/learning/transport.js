import { DefaultChatTransport, readUIMessageStream } from 'ai'
import { fetchStream } from '@/api/Index.js'
import { apiSendPageImage } from '@/api/PageImages.js'
import { t } from '@/i18n/Index.js'

/** Reasoning the browser keeps per answer (the server caps it at the same length). */
export const MAX_REASONING_LENGTH = 200000
/** Tool calls kept per answer, search results kept per call, and text lengths (the server checks the same bounds). */
export const TOOL_LIMITS = { calls: 30, results: 10, pages: 20, query: 200, title: 300, url: 2000, site: 200, error: 500 }

// AI SDK UI-message parts are built while streaming; reasoning arrives as its own part type.
function collect(parts, type) {
  return parts
    .filter(part => part.type === type)
    .map(part => (typeof part.text === 'string' ? part.text : ''))
    .join('')
}

const clip = (value, length) => (typeof value === 'string' ? Array.from(value.trim()).slice(0, length).join('') : '')
const record = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})

/**
 * The server's context-budget data part (`{ usedTokens, contextWindow, estimated }`): the last model request's
 * input + output, not cumulative usage. Anything unknown or non-positive is dropped, never shown as 0.
 */
export function contextBudgetOf(part) {
  if (!part || part.type !== 'data-context-budget') return undefined
  const data = record(part.data)
  const usedTokens = data.usedTokens
  const contextWindow = data.contextWindow
  if (!Number.isFinite(usedTokens) || usedTokens <= 0) return undefined
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return undefined
  return { usedTokens, contextWindow, estimated: data.estimated === true }
}

/**
 * A compact, storable record of one tool call: what it was asked for and what came back, for the reasoning timeline.
 * `after` is how much reasoning text came before it, so the timeline keeps the calls where they happened.
 * Page text and search snippets are not kept.
 */
export function toolRecord(part, after) {
  const name = part.type.slice('tool-'.length)
  const input = record(part.input)
  const output = part.state === 'output-available' ? record(part.output) : null
  const outputError = output && typeof output.error === 'string' && !(Array.isArray(output.results) && output.results.length) ? output.error : ''
  const error = part.state === 'output-error' ? clip(part.errorText, TOOL_LIMITS.error) || '-' : clip(outputError, TOOL_LIMITS.error)
  const tool = { id: String(part.toolCallId).slice(0, 100), name: name.slice(0, 64), status: error ? 'failed' : output ? 'done' : 'running', after }
  const query = clip(input.query, TOOL_LIMITS.query)
  if (query) tool.query = query
  if (Array.isArray(input.pages)) {
    const read = new Map((Array.isArray(output?.pages) ? output.pages : []).map(item => [record(item).page, record(item)]))
    tool.pages = input.pages.filter(Number.isInteger).slice(0, TOOL_LIMITS.pages)
      .map(page => (read.has(page) ? { page, ok: typeof read.get(page).text === 'string' } : { page }))
  }
  if (typeof output?.provider === 'string') tool.provider = output.provider.slice(0, 32)
  if (Array.isArray(output?.results)) {
    tool.results = output.results.slice(0, TOOL_LIMITS.results).map(item => record(item))
      .filter(item => typeof item.url === 'string' && item.url)
      .map(item => ({
        title: clip(item.title, TOOL_LIMITS.title) || clip(item.url, TOOL_LIMITS.title),
        url: item.url.slice(0, TOOL_LIMITS.url),
        ...(clip(item.site, TOOL_LIMITS.site) ? { site: clip(item.site, TOOL_LIMITS.site) } : {}),
      }))
  }
  if (error) tool.error = error
  return tool
}

/** The answer's tool calls in stream order, each placed after the reasoning that preceded it. */
export function collectTools(parts) {
  const tools = []
  let reasoning = 0
  for (const part of parts) {
    if (part.type === 'reasoning') reasoning += typeof part.text === 'string' ? part.text.length : 0
    else if (typeof part.type === 'string' && part.type.startsWith('tool-') && part.toolCallId) {
      tools.push(toolRecord(part, Math.min(reasoning, MAX_REASONING_LENGTH)))
    }
  }
  return tools.slice(0, TOOL_LIMITS.calls)
}

/**
 * Reads one answer stream (AI SDK UI message stream); `api` defaults to /api/chat.
 * `text` receives the answer text, `reasoning` the model's thinking text and `tools` its tool calls, all on every update.
 * `budget` receives `{ usedTokens, contextWindow, estimated }` whenever the server sends a valid context budget
 * (last model request, not cumulative); invalid or missing budgets are never passed on.
 */
export async function streamAnswer(request, signal, text, reasoning = () => {}, tools = () => {}, budget = () => {}, api = '/api/chat') {
  const { getPageImage, supportsPageImages: _supportsPageImages, ...wireRequest } = request
  const canRender = typeof getPageImage === 'function'
  if (canRender) wireRequest.supportsPageImages = true
  const imageRequests = new Set()
  const transport = new DefaultChatTransport({
    api,
    prepareSendMessagesRequest: () => ({ body: wireRequest }),
    // Accept-Language + 服务端文案本地化统一走 API 边界，流式解析保持原样。
    fetch: async (input, init) => fetchStream(input instanceof Request ? input.url : String(input), init),
  })
  const stream = await transport.sendMessages({
    chatId: request.documentId, trigger: 'submit-message', messageId: undefined, messages: [], abortSignal: signal,
  })
  let finished = false
  let finishReason
  // readUIMessageStream resets the message when the `start` chunk arrives, so a budget the server writes before the
  // model's first chunk must be delivered after `start`; otherwise the initial value would be dropped.
  const earlyBudget = { chunk: undefined, started: false }
  const inspected = stream.pipeThrough(new TransformStream({
    async transform(chunk, controller) {
      if (chunk.type === 'data-page-image-request') {
        const { id, requestId, pageNumber } = record(chunk.data)
        if (signal.aborted || finished || !canRender || chunk.transient !== true
          || requestId !== request.requestId || typeof id !== 'string'
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
          || imageRequests.has(id) || !Number.isSafeInteger(pageNumber)
          || pageNumber < 1 || pageNumber > request.totalPages || pageNumber === request.pageNumber
          || !request.nearbyPages.some(page => page.pageNumber === pageNumber)) return
        imageRequests.add(id)
        let image = null
        try { image = await getPageImage(pageNumber, signal) } catch { /* Report unavailable, never renderer paths/errors. */ }
        signal.throwIfAborted()
        // A timed-out or cancelled server nonce is terminal; never retry or retain the screenshot.
        try { await apiSendPageImage(id, typeof image === 'string' ? image : null, signal) } catch {
          signal.throwIfAborted()
        }
        return
      }
      if (chunk.type === 'finish') {
        finished = true
        finishReason = chunk.finishReason
      }
      if (chunk.type === 'abort') throw new Error(t('chat.aborted'))
      if (chunk.type === 'data-context-budget' && !earlyBudget.started) {
        earlyBudget.chunk = chunk
        return
      }
      if (chunk.type === 'start') {
        earlyBudget.started = true
        controller.enqueue(chunk)
        if (earlyBudget.chunk) controller.enqueue(earlyBudget.chunk)
        earlyBudget.chunk = undefined
        return
      }
      controller.enqueue(chunk)
    },
    flush(controller) {
      if (earlyBudget.chunk) controller.enqueue(earlyBudget.chunk)
    },
  }))
  let lastBudget = ''
  for await (const message of readUIMessageStream({ stream: inspected, terminateOnError: true })) {
    signal.throwIfAborted()
    text(collect(message.parts, 'text'))
    reasoning(collect(message.parts, 'reasoning').slice(0, MAX_REASONING_LENGTH))
    tools(collectTools(message.parts))
    const next = contextBudgetOf(message.parts.find(part => part.type === 'data-context-budget'))
    if (next) {
      const key = `${next.usedTokens}/${next.contextWindow}/${next.estimated}`
      if (key !== lastBudget) {
        lastBudget = key
        budget(next)
      }
    }
  }
  signal.throwIfAborted()
  if (!finished) throw new Error(t('chat.disconnected'))
  // Check after consuming the stream: a terminal error must not discard earlier text deltas.
  if (finishReason === 'length') {
    if (request.kind === 'question') return 'stopped'
    throw new Error(t('chat.explainLengthLimit'))
  }
  if (finishReason && finishReason !== 'stop') throw new Error(t(request.kind === 'explain' ? 'chat.explainIncomplete' : 'chat.answerIncomplete'))
}
