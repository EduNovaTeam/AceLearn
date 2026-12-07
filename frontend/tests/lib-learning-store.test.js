import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { http } from '@/api/http.js'
import { locale } from '@/i18n/Index.js'
import { LearningStore, STREAMING_SAVE_INTERVAL } from '@/lib/storage/learning-store.js'

// jsdom's Blob lacks text(); browsers have it natively.
if (typeof Blob.prototype.text !== 'function') {
  Blob.prototype.text = function text() {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error)
      reader.readAsText(this)
    })
  }
}

beforeEach(() => { locale.value = 'zh-CN' })
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const reply = (status, data) => ({ status, data })
const answer = (status, content) => ({
  id: 'a1', documentId: 'd1', sequence: 1, role: 'assistant', pageNumber: 1, kind: 'question', content, status, requestId: 'r1',
})

it('saves a streaming answer at most once per interval but always writes the final state', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const request = vi.spyOn(http, 'request').mockResolvedValue(reply(200, { ok: true, saved: 1 }))
  const store = new LearningStore().scoped('s1')
  await store.messages([answer('streaming', '第')])
  await store.messages([answer('streaming', '第一')])
  vi.advanceTimersByTime(STREAMING_SAVE_INTERVAL)
  await store.messages([answer('streaming', '第一段')])
  await store.messages([answer('completed', '第一段完')])
  expect(request.mock.calls.map(([config]) => [config.method, config.url, config.data.messages[0].content])).toEqual([
    ['put', '/api/learning/sessions/s1/messages', '第'],
    ['put', '/api/learning/sessions/s1/messages', '第一段'],
    ['put', '/api/learning/sessions/s1/messages', '第一段完'],
  ])
})

it('surfaces the server message, a generic text for network failures, and parses a blob error', async () => {
  const request = vi.spyOn(http, 'request')
  const store = new LearningStore()
  request.mockResolvedValueOnce(reply(409, { ok: false, error: '消息归属不可修改。' }))
  await expect(store.scoped('s1').messages([answer('completed', 'x')])).rejects.toThrow('消息归属不可修改。')
  request.mockRejectedValueOnce(new Error('Network Error'))
  await expect(store.listSessions()).rejects.toThrow('保存或读取失败，请检查网络后重试。')
  request.mockResolvedValueOnce(reply(404, new Blob([JSON.stringify({ ok: false, error: '会话不存在或已被删除。' })])))
  await expect(store.readDocument('s1')).rejects.toThrow('会话不存在或已被删除。')
})

it('sends only the path of a desktop document, and the content of a browser upload in one multipart request', async () => {
  const request = vi.spyOn(http, 'request').mockResolvedValue(reply(200, { ok: true, session: { id: 's1' } }))
  const workspace = { documentId: 'd1', fileName: '第一课.pdf', fileType: 'pdf', fileSize: 5, totalPages: 3, currentPage: 1 }
  const meta = { id: 's1', title: '第一课.pdf', documentId: 'd1', fileName: '第一课.pdf', fileType: 'pdf', totalPages: 3 }
  await new LearningStore().create({ id: 's1', title: '第一课.pdf' }, workspace, { path: '/home/user/第一课.pdf' })
  expect(request.mock.calls[0][0]).toMatchObject({
    method: 'post', url: '/api/learning/sessions', data: { session: meta, filePath: '/home/user/第一课.pdf' },
  })

  const file = new Blob(['%PDF-'], { type: 'application/pdf' })
  await new LearningStore().create({ id: 's1', title: '第一课.pdf' }, workspace, { blob: file })
  const [config] = request.mock.calls[1]
  expect(config).toMatchObject({ method: 'post', url: '/api/learning/sessions', timeout: 0 })
  expect(JSON.parse(config.data.get('session'))).toEqual(meta)
  expect(config.data.get('file').size).toBe(5)
})

it('edits a sent question and switches its branch through the conversation endpoints', async () => {
  const request = vi.spyOn(http, 'request')
    .mockResolvedValueOnce(reply(200, { ok: true, changed: true, requestId: 'r2', branchPath: ['r2'] }))
    .mockResolvedValueOnce(reply(200, { ok: true, branchPath: ['r1', 'r2'] }))
  const store = new LearningStore().scoped('s1')
  expect(await store.editQuestion('c1', 'm1', '新问题', { quotes: [], attachments: ['shot-2'] })).toMatchObject({ changed: true, requestId: 'r2' })
  expect(await store.selectBranch('c1', 'm1', 'r1')).toEqual({ ok: true, branchPath: ['r1', 'r2'] })
  expect(request.mock.calls.map(([config]) => [config.method, config.url, config.data])).toEqual([
    ['post', '/api/learning/sessions/s1/conversations/c1/questions/m1/edit', { text: '新问题', quotes: [], attachments: ['shot-2'] }],
    ['put', '/api/learning/sessions/s1/conversations/c1/branch', { messageId: 'm1', requestId: 'r1' }],
  ])
})
