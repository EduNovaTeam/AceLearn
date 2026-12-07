import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createUIMessageStreamResponse } from 'ai'
import { collectTools, contextBudgetOf, streamAnswer } from '@/lib/learning/transport.js'
import { locale } from '@/i18n/Index.js'

beforeEach(() => { locale.value = 'zh-CN' })

const request = {
  sessionId: 'session-1',
  sessionTitle: '测试课件',
  documentId: 'doc',
  pageNumber: 1,
  totalPages: 1,
  requestId: 'req',
  kind: 'explain',
  input: '讲解本页',
  currentPage: { pageNumber: 1, text: 'PDF', image: 'image' },
  nearbyPages: [],
  history: [],
}
const body = [
  { type: 'start', messageId: 'm' }, { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: '讲解正文' }, { type: 'text-end', id: 't' },
]
function fetchStream(chunks) {
  vi.stubGlobal('fetch', vi.fn(async () => createUIMessageStreamResponse({
    stream: new ReadableStream({
      start(controller) {
        chunks.forEach(chunk => controller.enqueue(chunk))
        controller.close()
      },
    }),
  })))
}
afterEach(() => vi.unstubAllGlobals())

it('completes a plain explanation stream without a metadata event', async () => {
  fetchStream([...body, { type: 'finish', finishReason: 'stop' }])
  const text = vi.fn()
  await expect(streamAnswer(request, new AbortController().signal, text)).resolves.toBeUndefined()
  expect(text.mock.calls.at(-1)).toEqual(['讲解正文'])
})

it('retains an error on truncated or disconnected explanations', async () => {
  fetchStream([...body, { type: 'finish', finishReason: 'length' }])
  await expect(streamAnswer(request, new AbortController().signal, vi.fn())).rejects.toThrow('输出上限')
  fetchStream(body)
  await expect(streamAnswer(request, new AbortController().signal, vi.fn())).rejects.toThrow('未完成')
})

it('reports streamed reasoning alongside the answer text', async () => {
  fetchStream([
    { type: 'start', messageId: 'm' },
    { type: 'reasoning-start', id: 'r' },
    { type: 'reasoning-delta', id: 'r', delta: '先看' },
    { type: 'reasoning-delta', id: 'r', delta: '这一页' },
    { type: 'reasoning-end', id: 'r' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '讲解正文' },
    { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: 'stop' },
  ])
  const text = vi.fn()
  const reasoning = vi.fn()
  await streamAnswer(request, new AbortController().signal, text, reasoning)
  expect(reasoning.mock.calls.at(-1)).toEqual(['先看这一页'])
  expect(text.mock.calls.at(-1)).toEqual(['讲解正文'])
})

it('leaves reasoning untouched when the stream has none', async () => {
  fetchStream([...body, { type: 'finish', finishReason: 'stop' }])
  const reasoning = vi.fn()
  await streamAnswer(request, new AbortController().signal, vi.fn(), reasoning)
  expect(reasoning.mock.calls.at(-1)).toEqual([''])
})

it('reports tool calls in order, placed after the reasoning that preceded them, with their results', async () => {
  fetchStream([
    { type: 'start', messageId: 'm' },
    { type: 'reasoning-start', id: 'r1' },
    { type: 'reasoning-delta', id: 'r1', delta: '先读第二页' },
    { type: 'reasoning-end', id: 'r1' },
    { type: 'tool-input-available', toolCallId: 'c1', toolName: 'read_pages', input: { pages: [2, 9] } },
    { type: 'tool-input-available', toolCallId: 'c2', toolName: 'web_search', input: { query: '牛顿第二定律' } },
    { type: 'tool-output-available', toolCallId: 'c1', output: { pages: [{ page: 2, text: '第二页正文' }, { page: 9, unavailable_reason: '超出' }] } },
    { type: 'tool-output-available', toolCallId: 'c2', output: {
      provider: 'bocha',
      results: [{ title: '牛顿定律', url: 'https://example.com/a', snippet: '很长的摘要', site: '甲站' }, { title: '无链接' }],
    } },
    { type: 'finish-step' },
    { type: 'start-step' },
    { type: 'reasoning-start', id: 'r2' },
    { type: 'reasoning-delta', id: 'r2', delta: '再作答' },
    { type: 'reasoning-end', id: 'r2' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '答案' },
    { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: 'stop' },
  ])
  const tools = vi.fn()
  await streamAnswer({ ...request, kind: 'question' }, new AbortController().signal, vi.fn(), vi.fn(), tools)
  // While the calls run they are reported as running.
  expect(tools.mock.calls.some(([calls]) => calls.length === 2 && calls.every(call => call.status === 'running'))).toBe(true)
  expect(tools.mock.calls.at(-1)).toEqual([[
    { id: 'c1', name: 'read_pages', status: 'done', after: 5, pages: [{ page: 2, ok: true }, { page: 9, ok: false }] },
    {
      id: 'c2', name: 'web_search', status: 'done', after: 5, query: '牛顿第二定律', provider: 'bocha',
      results: [{ title: '牛顿定律', url: 'https://example.com/a', site: '甲站' }],
    },
  ]])
})

it('marks a failed tool call and a search that returned only an error as failed', () => {
  expect(collectTools([
    { type: 'tool-web_search', toolCallId: 'a', state: 'output-available', input: { query: 'q' }, output: { results: [], error: '所有搜索服务都失败了。' } },
    { type: 'tool-read_pages', toolCallId: 'b', state: 'output-error', input: { pages: [1] }, errorText: 'boom' },
  ])).toEqual([
    { id: 'a', name: 'web_search', status: 'failed', after: 0, query: 'q', results: [], error: '所有搜索服务都失败了。' },
    { id: 'b', name: 'read_pages', status: 'failed', after: 0, pages: [{ page: 1 }], error: 'boom' },
  ])
})

it('reports only valid context budgets from the stream, keeping the latest', async () => {
  fetchStream([
    { type: 'start', messageId: 'm' },
    { type: 'data-context-budget', id: 'context-budget', data: { usedTokens: 1200, contextWindow: 131072, estimated: true } },
    { type: 'data-context-budget', id: 'context-budget', data: { usedTokens: 0, contextWindow: 131072, estimated: false } },
    { type: 'data-context-budget', id: 'context-budget', data: { usedTokens: 4200, contextWindow: 131072, estimated: false } },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '正文' },
    { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: 'stop' },
  ])
  const budget = vi.fn()
  await streamAnswer(request, new AbortController().signal, vi.fn(), vi.fn(), vi.fn(), budget)
  expect(budget.mock.calls).toEqual([
    [{ usedTokens: 1200, contextWindow: 131072, estimated: true }],
    [{ usedTokens: 4200, contextWindow: 131072, estimated: false }],
  ])
})

it('delivers a context budget written before the start chunk (server initial value)', async () => {
  fetchStream([
    { type: 'data-context-budget', id: 'context-budget', data: { usedTokens: 900, contextWindow: 131072, estimated: true } },
    { type: 'start', messageId: 'server-message' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '正文' },
    { type: 'text-end', id: 't' },
    { type: 'data-context-budget', id: 'context-budget', data: { usedTokens: 1500, contextWindow: 131072, estimated: false } },
    { type: 'finish', finishReason: 'stop' },
  ])
  const budget = vi.fn()
  await streamAnswer(request, new AbortController().signal, vi.fn(), vi.fn(), vi.fn(), budget)
  expect(budget.mock.calls).toEqual([
    [{ usedTokens: 900, contextWindow: 131072, estimated: true }],
    [{ usedTokens: 1500, contextWindow: 131072, estimated: false }],
  ])
})

it('drops unknown, non-positive or malformed context budgets', () => {
  expect(contextBudgetOf({ type: 'data-context-budget', data: { usedTokens: Number.NaN, contextWindow: 1024, estimated: false } })).toBeUndefined()
  expect(contextBudgetOf({ type: 'data-context-budget', data: { usedTokens: 0, contextWindow: 1024, estimated: false } })).toBeUndefined()
  expect(contextBudgetOf({ type: 'data-context-budget', data: { usedTokens: 10, contextWindow: -1, estimated: false } })).toBeUndefined()
  expect(contextBudgetOf({ type: 'data-context-budget', data: { usedTokens: 10, contextWindow: 1024 } }))
    .toEqual({ usedTokens: 10, contextWindow: 1024, estimated: false })
  expect(contextBudgetOf({ type: 'text-delta' })).toBeUndefined()
})

it('keeps the custom api path as the seventh argument', async () => {
  fetchStream([...body, { type: 'finish', finishReason: 'stop' }])
  await streamAnswer(request, new AbortController().signal, vi.fn(), vi.fn(), vi.fn(), vi.fn(), '/api/custom')
  const input = vi.mocked(globalThis.fetch).mock.calls[0]?.[0]
  expect(input instanceof Request ? input.url : String(input)).toBe('/api/custom')
})
