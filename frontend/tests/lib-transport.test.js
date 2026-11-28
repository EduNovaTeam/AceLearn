import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createUIMessageStreamResponse } from 'ai'
import { streamAnswer } from '@/lib/learning/transport.js'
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
