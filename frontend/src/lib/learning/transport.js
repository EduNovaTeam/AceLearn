import { DefaultChatTransport, readUIMessageStream } from 'ai'
import { fetchStream } from '@/api/Index.js'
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
 */
export async function streamAnswer(request, signal, text, reasoning = () => {}, tools = () => {}, api = '/api/chat') {
  const transport = new DefaultChatTransport({
    api,
    prepareSendMessagesRequest: () => ({ body: request }),
    // Accept-Language + 服务端文案本地化统一走 API 边界，流式解析保持原样。
    fetch: async (input, init) => fetchStream(input instanceof Request ? input.url : String(input), init),
  })
  const stream = await transport.sendMessages({
    chatId: request.documentId, trigger: 'submit-message', messageId: undefined, messages: [], abortSignal: signal,
  })
  let finished = false
  const inspected = stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (chunk.type === 'finish') {
        finished = true
        if (request.kind === 'explain' && chunk.finishReason === 'length') throw new Error(t('chat.explainLengthLimit'))
        if (request.kind === 'explain' && chunk.finishReason && chunk.finishReason !== 'stop') throw new Error(t('chat.explainIncomplete'))
      }
      if (chunk.type === 'abort') throw new Error(t('chat.aborted'))
      controller.enqueue(chunk)
    },
  }))
  for await (const message of readUIMessageStream({ stream: inspected, terminateOnError: true })) {
    signal.throwIfAborted()
    text(collect(message.parts, 'text'))
    reasoning(collect(message.parts, 'reasoning').slice(0, MAX_REASONING_LENGTH))
    tools(collectTools(message.parts))
  }
  signal.throwIfAborted()
  if (!finished) throw new Error(t('chat.disconnected'))
}
