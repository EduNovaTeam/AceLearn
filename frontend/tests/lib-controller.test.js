import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LearningController, branchInfoForConversation, visibleConversationMessages, withBranchInfo,
} from '@/lib/learning/controller.js'
import { composeInput } from '@/lib/learning/quotes.js'
import { locale } from '@/i18n/Index.js'

beforeEach(() => { locale.value = 'zh-CN' })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

function deferred() {
  let resolve
  let reject
  const promise = new Promise((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}

const workspace = {
  documentId: 'doc',
  fileName: 'test.pdf',
  fileType: 'pdf',
  fileSize: 4,
  totalPages: 3,
  currentPage: 1,
}
const quote = { id: 'q1', text: '引用原文', kind: 'page', page: 2, start: 3, length: 4 }

function memoryStore(initial = workspace, initialMessages = [], initialConversations = [{ id: 'c1', createdAt: 1 }]) {
  let stored = { ...initial }
  const records = new Map(initialMessages.map(message => [message.id, { ...message }]))
  let conversations = initialConversations
  const store = {
    restore: vi.fn(async () => ({ workspace: stored, conversations, messages: [...records.values()] })),
    position: vi.fn(async (documentId, page) => {
      if (stored.documentId === documentId) stored = { ...stored, currentPage: page }
      else throw new Error('foreign document')
    }),
    messages: vi.fn(async (messages) => {
      for (const message of messages) records.set(message.id, { ...message })
    }),
    createConversation: vi.fn(async (id) => { conversations = [...conversations, { id, createdAt: 2 }] }),
    reorderConversations: vi.fn(async ids => { conversations = ids.map(id => conversations.find(item => item.id === id)) }),
    deleteConversation: vi.fn(async (id) => {
      conversations = conversations.filter(item => item.id !== id)
      for (const [key, message] of records) if (message.conversationId === id) records.delete(key)
    }),
    editQuestion: vi.fn(),
    selectBranch: vi.fn(),
  }
  return { store, records, workspace: () => stored, conversations: () => conversations }
}

function dependencies(overrides = {}) {
  return {
    prepare: vi.fn(async snapshot => ({
      currentPage: { pageNumber: snapshot.pageNumber, text: 'PDF', image: 'image' },
      nearbyPages: [],
    })),
    stream: vi.fn(async (_request, _signal, text) => { text('完成的回答') }),
    session: () => ({ id: 'session-1', title: '测试课件' }),
    ...overrides,
  }
}

async function setup(overrides = {}, messages = [], conversations) {
  const memory = memoryStore(workspace, messages, conversations)
  const deps = dependencies(overrides)
  const controller = new LearningController(memory.store, deps)
  await controller.restore()
  return { ...memory, dependencies: deps, controller }
}

describe('page focus', () => {
  it('debounces the latest focused page, then flushes it on demand', async () => {
    vi.useFakeTimers()
    const { controller, store } = await setup()
    controller.focusPage(2)
    controller.focusPage(3)
    await vi.advanceTimersByTimeAsync(599)
    expect(store.position).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await controller.checkpoint()
    expect(store.position).toHaveBeenCalledTimes(1)
    expect(store.position).toHaveBeenCalledWith('doc', 3)
    expect(controller.getSnapshot().workspace).toMatchObject({ currentPage: 3 })

    controller.focusPage(1)
    await controller.flushPosition()
    expect(store.position).toHaveBeenLastCalledWith('doc', 1)
  })

  it('focuses a page without interrupting a running answer', async () => {
    const gate = deferred()
    let signal
    const { controller, store } = await setup({
      stream: async (_request, abort, text) => {
        signal = abort
        text('回答')
        await gate.promise
      },
    })
    const sending = controller.send('问题')
    await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('submitted'))
    controller.focusPage(3)
    expect(controller.getSnapshot().workspace?.currentPage).toBe(3)
    expect(signal.aborted).toBe(false)
    await controller.flushPosition()
    expect(store.position).toHaveBeenCalledWith('doc', 3)
    gate.resolve()
    await sending
    expect(controller.getSnapshot().messages[1]).toMatchObject({ status: 'completed', pageNumber: 1 })
  })

  it('ignores out-of-range, fractional, unchanged and locked page focuses', async () => {
    const { controller, store } = await setup()
    for (const page of [0, 4, 1.5, '2.0', null, undefined, NaN]) controller.focusPage(page)
    controller.focusPage(1)
    await controller.flushPosition()
    expect(store.position).not.toHaveBeenCalled()
    expect(controller.getSnapshot().workspace?.currentPage).toBe(1)

    controller.setLocked(true)
    controller.focusPage(2)
    expect(controller.getSnapshot().workspace?.currentPage).toBe(1)
    controller.setLocked(false)
    controller.focusPage(2)
    expect(controller.getSnapshot().workspace?.currentPage).toBe(2)
  })

  it('reports a failed position save and blocks session checkpoints', async () => {
    const { controller, store } = await setup()
    vi.mocked(store.position).mockRejectedValueOnce(new Error('quota'))
    controller.focusPage(2)
    await controller.flushPosition()
    expect(controller.getSnapshot().error).toContain('阅读位置保存失败')
    await expect(controller.checkpoint()).rejects.toThrow('保留当前会话')
  })
})

describe('questions and quotes', () => {

  it('passes lazy page capture only to the live stream, never into saved messages or history', async () => {
    const getPageImage = vi.fn(async () => 'transient-image')
    const { controller, store, dependencies: deps } = await setup({
      prepare: async snapshot => ({ currentPage: { pageNumber: snapshot.pageNumber, text: 'PDF', image: 'image' }, nearbyPages: [], getPageImage }),
    })
    await controller.send('Read page two')
    expect(deps.stream.mock.calls[0][0].getPageImage).toBe(getPageImage)
    expect(getPageImage).not.toHaveBeenCalled()
    for (const [messages] of store.messages.mock.calls) {
      for (const message of messages) {
        expect(message).not.toHaveProperty('getPageImage')
        expect(message).not.toHaveProperty('currentPage')
      }
    }
    await controller.send('Next question')
    for (const message of deps.stream.mock.calls[1][0].history) expect(message).not.toHaveProperty('getPageImage')
  })
  it('stores quotes on the user record and sends composed input and history', async () => {
    const { controller, dependencies: deps } = await setup()
    await controller.send('这是什么？', 'question', { quotes: [quote] })
    const user = controller.getSnapshot().messages[0]
    expect(user).toMatchObject({ role: 'user', kind: 'question', content: '这是什么？', pageNumber: 1 })
    expect(user.quotes).toEqual([quote])
    const expected = '【引用 1 · 第 2 页讲义原文】\n引用原文\n\n【问题】\n这是什么？'
    expect(expected).toBe(composeInput('这是什么？', [quote]))
    const request = vi.mocked(deps.stream).mock.calls[0][0]
    expect(request).toMatchObject({
      sessionId: 'session-1', sessionTitle: '测试课件',
      documentId: 'doc', pageNumber: 1, kind: 'question', input: expected,
      currentPage: { pageNumber: 1, text: 'PDF' }, nearbyPages: [],
    })
    expect(user).not.toHaveProperty('sessionId')
    expect(user).not.toHaveProperty('sessionTitle')

    await controller.send('再问一句')
    const history = vi.mocked(deps.stream).mock.calls[1][0].history
    const previousUser = history.find(message => message.role === 'user')
    expect(previousUser).toMatchObject({ content: expected })
    expect(previousUser).not.toHaveProperty('quotes')
    expect(vi.mocked(deps.stream).mock.calls[1][0].input).toBe('再问一句')
  })

  it('stores a plain copy of the quote', async () => {
    const { controller } = await setup()
    await controller.send('问题', 'question', { quotes: [{ ...quote, highlight: 'deckrush-quote' }] })
    expect(controller.getSnapshot().messages[0].quotes).toEqual([quote])
  })

  it('stores screenshot ids on the question and sends them with that question only', async () => {
    const { controller, dependencies: deps } = await setup()
    await controller.send('截图里是什么？', 'question', { attachments: ['a1', 'a2'] })
    expect(controller.getSnapshot().messages[0].attachments).toEqual(['a1', 'a2'])
    expect(vi.mocked(deps.stream).mock.calls[0][0].attachments).toEqual(['a1', 'a2'])

    await controller.send('再问一句')
    const next = vi.mocked(deps.stream).mock.calls[1][0]
    expect(next).not.toHaveProperty('attachments')
    expect(next.history.find(message => message.role === 'user')).not.toHaveProperty('attachments')

    await controller.send('讲解本页', 'explain', { attachments: ['a3'] })
    expect(vi.mocked(deps.stream).mock.calls[2][0]).not.toHaveProperty('attachments')
    expect(controller.getSnapshot().messages.at(-2)).not.toHaveProperty('attachments')
  })

  it('explains the requested page and never forwards quotes to an explanation', async () => {
    const { controller, dependencies: deps } = await setup()
    controller.focusPage(2)
    await controller.explainPage(3)
    const request = vi.mocked(deps.stream).mock.calls[0][0]
    expect(request).toMatchObject({ kind: 'explain', pageNumber: 3, input: '讲解本页' })
    expect(controller.getSnapshot().messages[0]).toMatchObject({
      role: 'user', kind: 'explain', pageNumber: 3, content: '讲解本页',
    })
    expect(controller.getSnapshot().messages[0].quotes).toBeUndefined()
    expect(controller.getSnapshot().workspace?.currentPage).toBe(2)

    await controller.send('讲解本页', 'explain', { quotes: [quote] })
    expect(vi.mocked(deps.stream).mock.calls[1][0].input).toBe('讲解本页')
    expect(vi.mocked(deps.stream).mock.calls[1][0].pageNumber).toBe(2)
  })

  it('rejects empty questions and questions over 4000 characters; quotes come on top of that limit', async () => {
    const { controller, dependencies: deps } = await setup()
    await controller.send('   ')
    expect(controller.getSnapshot().error).toBe('请输入 1～4000 字的问题。')
    expect(controller.getSnapshot().messages).toEqual([])

    await controller.send('x'.repeat(4001))
    expect(controller.getSnapshot().error).toBe('请输入 1～4000 字的问题。')
    expect(controller.getSnapshot().messages).toEqual([])
    expect(deps.stream).not.toHaveBeenCalled()

    const quotes = Array.from({ length: 8 }, (_, index) => ({ ...quote, id: `q${index}`, start: index * 600, text: 'x'.repeat(600) }))
    await controller.send('y'.repeat(4000), 'question', { quotes })
    expect(deps.stream).toHaveBeenCalledTimes(1)
    expect(vi.mocked(deps.stream).mock.calls[0][0].input).toBe(composeInput('y'.repeat(4000), quotes))
  })

  it('prepares a question with the courseware range it is given and an explanation with 5 pages on each side', async () => {
    const { controller, dependencies: deps } = await setup()
    await controller.send('问题', 'question', { range: { before: 2, after: 0 } })
    await controller.explainPage(1)
    expect(vi.mocked(deps.prepare).mock.calls.map(call => call[2])).toEqual([{ before: 2, after: 0 }, { before: 5, after: 5 }])
  })

  it('binds questions to the focused page and filters history across pages', async () => {
    const { controller, dependencies: deps } = await setup()
    controller.focusPage(3)
    await controller.send('直接提问')
    expect(controller.getSnapshot().messages.every(message => message.pageNumber === 3)).toBe(true)
    controller.focusPage(1)
    await controller.send('回到第一页')
    const calls = vi.mocked(deps.stream).mock.calls
    expect(calls[0][0]).toMatchObject({ pageNumber: 3, history: [] })
    expect(calls[1][0].history).toHaveLength(0)
    expect(controller.getSnapshot().messages[0].pageNumber).toBe(3)
  })
})

describe('reasoning persistence', () => {
  it('keeps streamed reasoning on the answer, saves it with the throttled writes and never sends it as history', async () => {
    vi.useFakeTimers()
    const gate = deferred()
    let emitText, emitReasoning
    const { controller, records, dependencies: deps } = await setup({
      stream: async (_request, _signal, text, reasoning) => {
        emitText = text
        emitReasoning = reasoning
        await gate.promise
      },
    })
    const sending = controller.send('问题')
    await vi.advanceTimersByTimeAsync(0)
    emitReasoning('先分析')
    expect(controller.getSnapshot().messages[1].reasoning).toBeUndefined()

    await vi.advanceTimersByTimeAsync(70)
    let answer = controller.getSnapshot().messages[1]
    expect(answer).toMatchObject({ reasoning: '先分析', content: '' })
    expect(records.get(answer.id)?.reasoning).toBe('先分析')

    emitReasoning('先分析再回答')
    emitText('答案')
    gate.resolve()
    await sending
    answer = controller.getSnapshot().messages[1]
    expect(answer).toMatchObject({ reasoning: '先分析再回答', content: '答案', status: 'completed' })
    expect(records.get(answer.id)?.reasoning).toBe('先分析再回答')

    // Reasoning is display-only: the next request's history must not carry it.
    deps.stream = vi.fn(async (_request, _signal, text) => { text('第二个回答') })
    await controller.send('再问')
    const history = vi.mocked(deps.stream).mock.calls[0][0].history
    expect(history.find(message => message.role === 'assistant')).not.toHaveProperty('reasoning')
  })
})

describe('generation lifecycle', () => {
  it('publishes generation feedback before the question is saved', async () => {
    const gate = deferred()
    const { controller, store } = await setup()
    vi.mocked(store.messages).mockImplementationOnce(() => gate.promise)
    const sending = controller.send('讲解本页', 'explain')
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'preparing', phases: { explain: 'preparing', question: 'idle' }, explainPhases: { 1: 'preparing' }, messages: [],
    })
    gate.resolve()
    await sending
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', phases: { explain: 'idle', question: 'idle' }, explainPhases: {} })
  })

  it('explains several pages at the same time, one request per page; stopping one page leaves the others running', async () => {
    const gates = new Map([[1, deferred()], [2, deferred()]])
    const { controller, dependencies: deps } = await setup({
      stream: vi.fn(async (request, signal, text) => {
        await Promise.race([gates.get(request.pageNumber).promise, new Promise(resolve => signal.addEventListener('abort', resolve))])
        text(`第 ${request.pageNumber} 页讲解`)
      }),
    })
    const first = controller.explainPage(1)
    const second = controller.explainPage(2)
    await vi.waitFor(() => expect(controller.getSnapshot().explainPhases).toEqual({ 1: 'submitted', 2: 'submitted' }))
    // The same page is busy: a second request for it is ignored.
    await controller.explainPage(1)
    expect(deps.stream).toHaveBeenCalledTimes(2)

    await controller.stop('explain', 1)
    await first
    expect(controller.getSnapshot().explainPhases).toEqual({ 2: 'submitted' })
    gates.get(2).resolve()
    await second
    const lectures = controller.getSnapshot().messages.filter(message => message.kind === 'explain' && message.role === 'assistant')
    expect(lectures.map(message => [message.pageNumber, message.status])).toEqual([[1, 'stopped'], [2, 'completed']])
    expect(lectures[1].content).toBe('第 2 页讲解')
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', explainPhases: {} })
  })

  it('keeps explanation and question lanes independent: asking, answering and stopping while a page is explained', async () => {
    const explainGate = deferred()
    const { controller, dependencies: deps } = await setup({
      stream: vi.fn(async (request, _signal, text) => {
        if (request.kind === 'explain') await explainGate.promise
        text(request.kind === 'explain' ? '讲解正文' : '回答正文')
      }),
    })
    const explaining = controller.send('讲解本页', 'explain')
    await vi.waitFor(() => expect(controller.getSnapshot().phases.explain).toBe('submitted'))
    // 讲解生成中：提问照常发送并完成，讲解通道不受影响。
    await controller.send('这里为什么成立？')
    expect(deps.stream).toHaveBeenCalledTimes(2)
    expect(controller.getSnapshot().phases).toEqual({ explain: 'submitted', question: 'idle' })
    const answer = controller.getSnapshot().messages.find(message => message.kind === 'question' && message.role === 'assistant')
    expect(answer).toMatchObject({ content: '回答正文', status: 'completed' })
    // 停止提问不会停掉讲解；同一通道仍然一次只跑一个请求。
    await controller.stop('question')
    await controller.send('讲解本页', 'explain')
    expect(deps.stream).toHaveBeenCalledTimes(2)
    explainGate.resolve()
    await explaining
    const lecture = controller.getSnapshot().messages.find(message => message.kind === 'explain' && message.role === 'assistant')
    expect(lecture).toMatchObject({ content: '讲解正文', status: 'completed' })
    expect(controller.getSnapshot().phase).toBe('idle')
  })

  it('flushes partial text on a timer, freezes it on stop and ignores late completion', async () => {
    vi.useFakeTimers()
    const gate = deferred()
    let emit
    const { controller, records, store } = await setup({
      stream: async (_request, _signal, text) => {
        emit = text
        await gate.promise
      },
    })
    const sending = controller.send('问题')
    await vi.advanceTimersByTimeAsync(0)
    emit('已收到')
    expect(controller.getSnapshot().messages[1].content).toBe('')
    await vi.advanceTimersByTimeAsync(70)
    const answer = controller.getSnapshot().messages[1]
    expect(records.get(answer.id)?.content).toBe('已收到')
    expect(answer.content).toBe('已收到')
    expect(store.messages).toHaveBeenCalledTimes(2)

    emit('已收到但尚未批量保存')
    const stop1 = controller.stop()
    const stop2 = controller.stop()
    gate.resolve()
    await Promise.all([stop1, stop2, sending])
    emit('迟到')
    expect(controller.getSnapshot().messages[1]).toMatchObject({ content: '已收到但尚未批量保存', status: 'stopped' })
    expect(records.get(answer.id)?.status).toBe('stopped')
  })

  it('holds the submit lock until the final save completes', async () => {
    const streamGate = deferred(), saveGate = deferred()
    const { controller, store, dependencies: deps } = await setup({ stream: vi.fn(() => streamGate.promise) })
    const sending = controller.send('问题')
    await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('submitted'))
    vi.mocked(store.messages).mockImplementationOnce(() => saveGate.promise)
    const stopping = controller.stop()
    expect(controller.getSnapshot()).toMatchObject({ phase: 'submitted', phases: { question: 'submitted' } })
    await controller.send('不能抢先发送')
    expect(deps.stream).toHaveBeenCalledTimes(1)
    saveGate.resolve()
    streamGate.resolve()
    await Promise.all([stopping, sending])
    expect(controller.getSnapshot().messages[1].status).toBe('stopped')
  })

  it('retains partial text on a network error and allows another question', async () => {
    const { controller, dependencies: deps } = await setup({
      stream: async (_request, _signal, text) => {
        text('部分内容')
        throw new Error('断网')
      },
    })
    await controller.send('问题')
    expect(controller.getSnapshot().messages[1]).toMatchObject({ content: '部分内容', status: 'error', error: '断网' })
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', phases: { question: 'idle' }, error: '断网' })
    deps.stream = vi.fn(async (_request, _signal, text) => text('新回答'))
    await controller.send('再问')
    expect(controller.getSnapshot().messages).toHaveLength(4)
    expect(controller.getSnapshot().messages[3]).toMatchObject({ content: '新回答', status: 'completed' })
  })

  it('stops before the first token and lets a new page question start', async () => {
    const gate = deferred()
    let lateText, oldSignal
    const { controller, dependencies: deps } = await setup({
      stream: async (_request, signal, text) => {
        oldSignal = signal
        lateText = text
        await gate.promise
      },
    })
    const sending = controller.send('旧问题')
    await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('submitted'))
    controller.focusPage(2)
    await controller.stop()
    expect(oldSignal.aborted).toBe(true)
    deps.stream = vi.fn(async (_request, _signal, text) => text('新页回答'))
    await controller.send('新问题')
    lateText('不应出现的迟到文字')
    gate.resolve()
    await sending
    expect(controller.getSnapshot().messages[1]).toMatchObject({ status: 'stopped', pageNumber: 1, content: '' })
    expect(controller.getSnapshot().messages[3]).toMatchObject({ status: 'completed', pageNumber: 2, content: '新页回答' })
  })

  it('cancels during preparation and never streams its late material', async () => {
    const gate = deferred()
    const { controller, dependencies: deps } = await setup({ prepare: () => gate.promise })
    const sending = controller.send('问题')
    await vi.waitFor(() => expect(controller.getSnapshot().messages).toHaveLength(2))
    await controller.stop()
    gate.resolve({ currentPage: { pageNumber: 1, text: '', image: 'image' }, nearbyPages: [] })
    await sending
    expect(deps.stream).not.toHaveBeenCalled()
    expect(controller.getSnapshot().messages[1]).toMatchObject({ status: 'stopped', content: '' })
  })

  it('keeps the question lane locked until the final save of a stopped answer', async () => {
    const gate = deferred(), saveGate = deferred()
    const { controller, store } = await setup({ stream: () => gate.promise })
    const sending = controller.send('问题')
    await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('submitted'))
    vi.mocked(store.messages).mockImplementationOnce(() => saveGate.promise)
    const stopping = controller.stop()
    expect(controller.getSnapshot().phases.question).not.toBe('idle')
    saveGate.resolve()
    gate.resolve()
    await Promise.all([stopping, sending])
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', phases: { question: 'idle' } })
  })

  it('does not call the model when page material preparation fails', async () => {
    const deps = dependencies({ prepare: vi.fn(async () => { throw new Error('页面材料准备失败') }) })
    const memory = memoryStore()
    const controller = new LearningController(memory.store, deps)
    await controller.restore()
    await controller.send('讲解本页', 'explain')
    expect(deps.stream).not.toHaveBeenCalled()
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'idle', phases: { explain: 'idle' }, explainPhases: {}, error: '页面材料准备失败',
    })
    expect(controller.getSnapshot().messages[1].status).toBe('error')
  })

  it('does not call the model when the initial messages cannot be saved', async () => {
    const memory = memoryStore()
    vi.mocked(memory.store.messages).mockRejectedValueOnce(new Error('容量不足'))
    const deps = dependencies()
    const controller = new LearningController(memory.store, deps)
    await controller.restore()
    await controller.send('讲解本页', 'explain')
    expect(deps.stream).not.toHaveBeenCalled()
    expect(controller.getSnapshot().phase).toBe('idle')
    expect(controller.getSnapshot().messages).toHaveLength(2)
    expect(controller.getSnapshot().messages[1].status).toBe('error')
    expect(controller.getSnapshot().error).toBe('容量不足')
  })

  it('marks the answer incomplete when its final save fails and blocks checkpoints', async () => {
    const gate = deferred()
    const { controller, store } = await setup({
      stream: async (_request, _signal, text) => {
        text('完整回答')
        await gate.promise
      },
    })
    const sending = controller.send('问题')
    await vi.waitFor(() => expect(controller.getSnapshot().messages[1]?.content).toBe('完整回答'))
    vi.mocked(store.messages).mockRejectedValue(new Error('quota'))
    gate.resolve()
    await sending
    expect(controller.getSnapshot().messages[1]).toMatchObject({
      content: '完整回答', status: 'error', error: '保存失败，内容未完成保存',
    })
    expect(controller.getSnapshot().error).toContain('回答保存失败')
    await expect(controller.checkpoint()).rejects.toThrow('保留当前会话')
  })

  it('graceful checkpoint lets every in-flight generation finish and saves its final answer', async () => {
    const gates = new Map([[1, deferred()], [2, deferred()]])
    const signals = []
    const { controller, records, dependencies: deps } = await setup({
      stream: vi.fn(async (request, signal, text) => {
        signals.push(signal)
        text(`第 ${request.pageNumber} 页讲解`)
        await gates.get(request.pageNumber).promise
      }),
    })
    const first = controller.explainPage(1)
    const second = controller.explainPage(2)
    await vi.waitFor(() => expect(controller.getSnapshot().explainPhases).toEqual({ 1: 'submitted', 2: 'submitted' }))
    expect(controller.getSnapshot().settling).toBe(false)
    const checkpointing = controller.checkpoint({ graceful: true })
    // 检查点期间：显示等待状态、不接受新生成、不中止任何通道。
    expect(controller.getSnapshot().settling).toBe(true)
    await controller.send('检查点期间的新问题')
    expect(deps.stream).toHaveBeenCalledTimes(2)
    expect(signals.map(signal => signal.aborted)).toEqual([false, false])
    gates.get(1).resolve()
    gates.get(2).resolve()
    await Promise.all([first, second, checkpointing])
    expect(controller.getSnapshot()).toMatchObject({ settling: false, phase: 'idle', explainPhases: {} })
    const lectures = controller.getSnapshot().messages
      .filter(message => message.kind === 'explain' && message.role === 'assistant')
    expect(lectures.map(message => message.status)).toEqual(['completed', 'completed'])
    expect([...records.values()].filter(message => message.kind === 'explain' && message.role === 'assistant')
      .every(message => message.status === 'completed')).toBe(true)
  })

  it('graceful checkpoint waits through page material preparation and still streams the answer', async () => {
    const gate = deferred()
    const { controller, dependencies: deps } = await setup({
      prepare: vi.fn(async snapshot => {
        await gate.promise
        return { currentPage: { pageNumber: snapshot.pageNumber, text: 'PDF', image: 'image' }, nearbyPages: [] }
      }),
    })
    const sending = controller.send('问题')
    await vi.waitFor(() => expect(deps.prepare).toHaveBeenCalledTimes(1))
    const checkpointing = controller.checkpoint({ graceful: true })
    expect(controller.getSnapshot().settling).toBe(true)
    gate.resolve()
    await Promise.all([sending, checkpointing])
    expect(deps.stream).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().messages[1]).toMatchObject({ status: 'completed', content: '完成的回答' })
    expect(controller.getSnapshot().settling).toBe(false)
  })

  it('an explicit stop stays immediate while a graceful checkpoint is waiting', async () => {
    let aborted = false
    const { controller } = await setup({
      stream: (_request, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true
          reject(new DOMException('stopped', 'AbortError'))
        })
      }),
    })
    const sending = controller.send('问题')
    await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('submitted'))
    const checkpointing = controller.checkpoint({ graceful: true })
    await controller.stop()
    await Promise.all([sending, checkpointing])
    expect(aborted).toBe(true)
    expect(controller.getSnapshot().messages[1]).toMatchObject({ status: 'stopped' })
    expect(controller.getSnapshot()).toMatchObject({ settling: false, phase: 'idle' })
  })

  it('a plain checkpoint still stops a running answer immediately', async () => {
    let aborted = false
    const { controller } = await setup({
      stream: (_request, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true
          reject(new DOMException('stopped', 'AbortError'))
        })
      }),
    })
    const sending = controller.send('问题')
    await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('submitted'))
    await controller.checkpoint()
    expect(aborted).toBe(true)
    await sending
    expect(controller.getSnapshot().messages[1].status).toBe('stopped')
  })

  it('a failed final save makes the graceful checkpoint refuse to release the session', async () => {
    const gate = deferred()
    const { controller, store } = await setup({
      stream: async (_request, _signal, text) => {
        text('完整回答')
        await gate.promise
      },
    })
    const sending = controller.send('问题')
    await vi.waitFor(() => expect(controller.getSnapshot().messages[1]?.content).toBe('完整回答'))
    vi.mocked(store.messages).mockRejectedValue(new Error('quota'))
    const checkpointing = controller.checkpoint({ graceful: true })
    gate.resolve()
    await expect(checkpointing).rejects.toThrow('保留当前会话')
    await sending
    expect(controller.getSnapshot().settling).toBe(false)
    expect(controller.locked).toBe(false)
  })

  it('reports a restore failure and never generates before the store is restored', async () => {
    const memory = memoryStore()
    vi.mocked(memory.store.restore).mockRejectedValueOnce(new Error('blocked'))
    const deps = dependencies()
    const controller = new LearningController(memory.store, deps)
    await controller.send('问题')
    expect(deps.stream).not.toHaveBeenCalled()
    expect(controller.getSnapshot().messages).toEqual([])
    await controller.restore()
    expect(controller.getSnapshot()).toMatchObject({
      ready: true, error: '无法读取学习记录，请检查网络后刷新。', messages: [],
    })
  })
})

describe('conversations (chat tabs)', () => {
  const asked = (controller, conversationId) => controller.getSnapshot().messages
    .filter(message => message.conversationId === conversationId).map(message => message.content)

  it('files each question under the open conversation; the model sees that conversation and every explanation', async () => {
    const { controller, dependencies: deps } = await setup()
    expect(controller.getSnapshot()).toMatchObject({ conversations: [{ id: 'c1' }], conversationId: 'c1' })
    await controller.explainPage(1)
    await controller.send('第一个对话的问题')
    await controller.createConversation()
    const second = controller.getSnapshot().conversationId
    expect(controller.getSnapshot().conversations.map(item => item.id)).toEqual(['c1', second])
    await controller.send('第二个对话的问题')

    expect(asked(controller, 'c1')).toEqual(['第一个对话的问题', '完成的回答'])
    expect(asked(controller, second)).toEqual(['第二个对话的问题', '完成的回答'])
    expect(controller.getSnapshot().messages.filter(message => message.kind === 'explain').every(message => !('conversationId' in message))).toBe(true)
    const request = vi.mocked(deps.stream).mock.calls[2][0]
    expect(request.conversationId).toBe(second)
    expect(request.history.map(message => message.content)).toEqual(['讲解本页', '完成的回答'])
    expect(vi.mocked(deps.stream).mock.calls[0][0].conversationId).toBe('c1')
  })

  it('keeps the open chat and rolls back a failed move without losing new tabs or changed branches', async () => {
    const { controller, store, conversations } = await setup({}, [], [{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    const failed = deferred()
    const first = controller.reorderConversations(['c', 'a', 'b'])
    await first
    expect(conversations().map(item => item.id)).toEqual(['c', 'a', 'b'])
    expect(controller.getSnapshot().conversationId).toBe('a')
    store.reorderConversations.mockReturnValueOnce(failed.promise)
    const save = controller.reorderConversations(['a', 'b', 'c'])
    await vi.waitFor(() => expect(controller.getSnapshot().conversations[0].id).toBe('a'))
    controller.setBranchPath('b', ['new-branch'])
    const adding = controller.createConversation()
    const added = controller.getSnapshot().conversationId
    failed.reject(new Error('offline'))
    await Promise.all([save, adding])
    expect(controller.getSnapshot()).toMatchObject({
      conversationId: added, error: 'offline',
      conversations: [{ id: 'c' }, { id: 'a' }, { id: 'b', branchPath: ['new-branch'] }, { id: added }],
    })
    await controller.checkpoint()
  })

  it('reopens on the conversation asked in last', async () => {
    const memory = memoryStore()
    const first = new LearningController(memory.store, dependencies())
    await first.restore()
    await first.createConversation()
    const second = first.getSnapshot().conversationId
    await first.send('问题')
    first.selectConversation('c1')

    const reopened = new LearningController(memory.store, dependencies())
    await reopened.restore()
    expect(reopened.getSnapshot().conversationId).toBe(second)
  })

  it('answers in two conversations at once; stopping only stops the open one', async () => {
    const gates = new Map()
    const { controller } = await setup({
      stream: vi.fn(async (request, signal) => {
        const gate = deferred()
        gates.set(request.conversationId, gate)
        signal.addEventListener('abort', () => gate.reject(new DOMException('stopped', 'AbortError')))
        await gate.promise
      }),
    })
    const first = controller.send('第一个')
    await vi.waitFor(() => expect(gates.has('c1')).toBe(true))
    await controller.createConversation()
    const second = controller.getSnapshot().conversationId
    // The new conversation is idle and can ask while the first one is still answering.
    expect(controller.getSnapshot().phases.question).toBe('idle')
    const answering = controller.send('第二个')
    await vi.waitFor(() => expect(gates.has(second)).toBe(true))
    expect(Object.keys(controller.getSnapshot().questionPhases).sort()).toEqual(['c1', second].sort())

    await controller.stop('question')
    await answering
    expect(controller.getSnapshot().messages.find(message => message.conversationId === second && message.role === 'assistant').status).toBe('stopped')
    expect(Object.keys(controller.getSnapshot().questionPhases)).toEqual(['c1'])
    controller.selectConversation('c1')
    expect(controller.getSnapshot()).toMatchObject({ phases: { question: 'submitted' }, phase: 'submitted' })
    gates.get('c1').resolve()
    await first
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', questionPhases: {} })
  })

  it('undoes a conversation the server could not create', async () => {
    const { controller, store } = await setup()
    vi.mocked(store.createConversation).mockRejectedValueOnce(new Error('offline'))
    await controller.createConversation()
    expect(controller.getSnapshot()).toMatchObject({ conversations: [{ id: 'c1' }], conversationId: 'c1', error: '新对话创建失败，请重试。' })
  })

  it('closes a conversation: stops its answer, drops its messages and opens its right neighbour, or the left one', async () => {
    const gate = deferred()
    const { controller, store, conversations, dependencies: deps } = await setup({
      stream: vi.fn(async (_request, signal) => {
        signal.addEventListener('abort', () => gate.reject(new DOMException('stopped', 'AbortError')))
        await gate.promise
      }),
    })
    await controller.createConversation()
    const second = controller.getSnapshot().conversationId
    await controller.createConversation()
    const third = controller.getSnapshot().conversationId
    controller.selectConversation(second)
    const answering = controller.send('慢')
    await vi.waitFor(() => expect(deps.stream).toHaveBeenCalledTimes(1))

    await controller.closeConversation(second)
    await answering
    expect(store.deleteConversation).toHaveBeenCalledWith(second)
    // The stopped answer was saved before the conversation was deleted.
    expect(vi.mocked(store.messages).mock.invocationCallOrder.at(-1)).toBeLessThan(vi.mocked(store.deleteConversation).mock.invocationCallOrder[0])
    expect(controller.getSnapshot()).toMatchObject({ conversationId: third, questionPhases: {}, phase: 'idle' })
    expect(controller.getSnapshot().messages).toEqual([])
    expect(conversations().map(item => item.id)).toEqual(['c1', third])

    await controller.closeConversation(third)
    expect(controller.getSnapshot()).toMatchObject({ conversations: [{ id: 'c1' }], conversationId: 'c1' })
    await controller.closeConversation('c1')
    expect(store.deleteConversation).toHaveBeenCalledTimes(2)
    expect(controller.getSnapshot().conversations).toHaveLength(1)
  })

  it('keeps a conversation the server refused to close', async () => {
    const { controller, store } = await setup()
    await controller.createConversation()
    vi.mocked(store.deleteConversation).mockRejectedValueOnce(new Error('对话不存在或已被关闭。'))
    await controller.closeConversation('c1')
    expect(controller.getSnapshot().conversations).toHaveLength(2)
    expect(controller.getSnapshot().error).toBe('对话不存在或已被关闭。')
  })
})

describe('question branches', () => {
  it('starts a fresh conversation with an explicit root and links the next question to it', async () => {
    const { controller, records } = await setup()
    await controller.send('第一问')
    await controller.send('第二问')
    const questions = [...records.values()].filter(message => message.role === 'user')
    expect(questions[0].parentRequestId).toBeNull()
    expect(questions[1].parentRequestId).toBe(questions[0].requestId)
    expect(controller.getSnapshot().conversations[0].branchPath).toEqual(questions.map(message => message.requestId))
  })
  const oldUser = {
    id: 'u-old', documentId: 'doc', sequence: 0, role: 'user', pageNumber: 1, kind: 'question', content: '旧问题',
    status: 'completed', requestId: 'r-old', conversationId: 'c1', quotes: [quote], attachments: ['shot-1'],
  }
  const oldAnswer = {
    id: 'a-old', documentId: 'doc', sequence: 1, role: 'assistant', pageNumber: 1, kind: 'question', content: '旧回答',
    status: 'completed', requestId: 'r-old', conversationId: 'c1',
  }
  const branchConversation = { id: 'c1', createdAt: 1, branchPath: ['r-old'] }
  const editedTurn = {
    changed: true, requestId: 'r-new', branchPath: ['r-new'],
    user: { ...oldUser, id: 'u-new', sequence: 2, requestId: 'r-new', content: '新问题' },
    answer: { ...oldAnswer, id: 'a-new', sequence: 3, requestId: 'r-new', content: '', status: 'pending' },
  }

  it('refuses an edit whose original page disappeared without touching the draft or blocking a checkpoint', async () => {
    const messages = [oldUser, oldAnswer].map(message => ({ ...message, pageNumber: 4 }))
    const { controller, store, dependencies: deps } = await setup({}, messages, [branchConversation])
    const onAccepted = vi.fn()
    expect(await controller.editQuestion(oldUser.id, '新问题', { onAccepted })).toBe(false)
    expect(store.editQuestion).not.toHaveBeenCalled()
    expect(onAccepted).not.toHaveBeenCalled()
    expect(deps.prepare).not.toHaveBeenCalled()
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', messages, error: expect.stringContaining('页面已不存在') })
    await controller.checkpoint({ graceful: true })
    await controller.send('改问本页')
    expect(deps.stream.mock.calls[0][0]).toMatchObject({ pageNumber: 1, input: '改问本页' })
  })

  it('reserves an edit across tab switches while queuing distinct sequence numbers for a lecture and a second chat', async () => {
    const writing = deferred(), saved = deferred(), finishAnswer = deferred()
    const stream = vi.fn(async (request, _signal, text) => {
      if (request.requestId === editedTurn.requestId) await finishAnswer.promise
      text(`回答：${request.input}`)
    })
    const { controller, store, records } = await setup({ stream }, [oldUser, oldAnswer], [branchConversation, { id: 'c2' }])
    store.editQuestion.mockImplementationOnce(() => { writing.resolve(); return saved.promise })
    const editing = controller.editQuestion(oldUser.id, '新问题')
    await writing.promise
    const lecture = controller.explainPage(1)
    controller.selectConversation('c2')
    expect(controller.getSnapshot().phases.question).toBe('idle')
    const other = controller.send('另一个对话')
    controller.selectConversation('c1')
    expect(controller.getSnapshot()).toMatchObject({ questionPhases: { c1: 'preparing', c2: 'preparing' }, explainPhases: { 1: 'preparing' } })
    const raced = controller.send('不能抢走编辑的通道')
    const reedit = controller.editQuestion(oldUser.id, '第二次编辑')
    const switching = controller.selectBranch(oldUser.id, oldUser.requestId)
    saved.resolve(editedTurn)
    await Promise.all([lecture, other, raced])
    expect(await reedit).toBe(false)
    expect(await switching).toBe(false)
    expect(store.editQuestion).toHaveBeenCalledTimes(1)
    expect(store.selectBranch).not.toHaveBeenCalled()
    expect(controller.getSnapshot().questionPhases).toEqual({ c1: 'submitted' })
    expect(stream.mock.calls.map(([request]) => request.input)).toEqual(expect.arrayContaining(['讲解本页', '另一个对话']))
    finishAnswer.resolve()
    expect(await editing).toBe(true)
    expect(stream).toHaveBeenCalledTimes(3)
    expect(records.get('a-new')).toMatchObject({ status: 'completed', content: expect.stringContaining('新问题') })
    expect([...records.values()].map(message => message.sequence).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    await controller.send('同页追问')
    const history = stream.mock.calls.at(-1)[0].history
    expect(history.map(message => message.sequence)).toEqual([2, 3, 4, 5])
    expect(history.map(message => message.kind)).toEqual(['question', 'question', 'explain', 'explain'])
  })

  it('does not reuse server-assigned edit sequences when an earlier lecture could only save its terminal error', async () => {
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    store.messages.mockRejectedValueOnce(new Error('首次保存失败'))
    store.editQuestion.mockResolvedValueOnce(editedTurn)
    await Promise.all([controller.explainPage(1), controller.editQuestion(oldUser.id, '新问题')])
    expect(deps.stream.mock.calls.map(([request]) => request.requestId)).toEqual(['r-new'])
    expect([...records.values()].filter(message => message.kind === 'explain')).toMatchObject([
      { sequence: 4, role: 'user' }, { sequence: 5, status: 'error', error: '首次保存失败' },
    ])
    expect(records.get('a-new')).toMatchObject({ sequence: 3, status: 'completed' })
    await expect(controller.checkpoint()).rejects.toThrow('保留当前会话')
  })

  it('recovers an acknowledged-by-read terminal lecture and avoids duplicate history sequences after reopening', async () => {
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    const write = store.messages.getMockImplementation()
    store.messages.mockRejectedValueOnce(new Error('首次写入失败')).mockImplementationOnce(async messages => {
      await write(messages)
      throw new Error('终态已写入但响应丢失')
    })
    await controller.explainPage(1)
    expect(deps.stream).not.toHaveBeenCalled()
    const savedLecture = [...records.values()].slice(-2)
    expect(controller.getSnapshot().messages.slice(-2)).toEqual(savedLecture)
    await controller.send('讲解之后的提问')
    expect([...records.values()].map(item => item.sequence)).toEqual([0, 1, 2, 3, 4, 5])
    expect(deps.stream.mock.calls[0][0].history.map(item => item.id)).toEqual([...records.keys()].slice(0, 4))
    const reopened = new LearningController(store, deps)
    store.restore.mockResolvedValueOnce({ workspace, conversations: controller.getSnapshot().conversations, messages: [...records.values()] })
    await reopened.restore()
    await reopened.send('重开后追问')
    expect(deps.stream.mock.calls.at(-1)[0].history.map(item => item.sequence)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('recovers a first write before another queued lane allocates, without starting a second model turn', async () => {
    const { controller, store, records, dependencies: deps } = await setup()
    const write = store.messages.getMockImplementation()
    store.messages.mockImplementationOnce(async messages => {
      await write(messages)
      throw new Error('首次写入响应丢失')
    })
    await Promise.all([controller.explainPage(1), controller.send('同步提问')])
    expect([...records.values()].map(item => item.sequence)).toEqual([0, 1, 2, 3])
    expect([...records.values()].filter(item => item.role === 'assistant').map(item => item.status)).toEqual(['completed', 'completed'])
    expect(deps.stream).toHaveBeenCalledTimes(2)
    await controller.checkpoint()
  })

  it('reserves a lost receipt across lanes, then edits the recovered question without overwriting its original branch', async () => {
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation, { id: 'c2' }])
    const write = store.messages.getMockImplementation()
    store.messages.mockRejectedValueOnce(new Error('首次写入失败')).mockImplementationOnce(async messages => {
      await write(messages)
      store.restore.mockRejectedValueOnce(new Error('暂时无法回读'))
      throw new Error('终态响应丢失')
    })
    await controller.send('已落库的原问题')
    const saved = [...records.values()].at(-2)
    expect(controller.getSnapshot().messages.at(-2)).toMatchObject({ id: saved.id, localOnly: true })
    controller.selectConversation('c2')
    await controller.send('独立对话')
    expect([...records.values()].at(-2)).toMatchObject({ sequence: 4, conversationId: 'c2', parentRequestId: null })
    controller.selectConversation('c1')
    store.restore.mockResolvedValueOnce({ workspace, messages: [...records.values()], conversations: [
      { ...branchConversation, branchPath: ['r-old', saved.requestId] }, { id: 'c2' },
    ] })
    store.editQuestion.mockResolvedValueOnce({
      ...editedTurn, branchPath: ['r-old', 'r-new'],
      user: { ...editedTurn.user, sequence: 6, parentRequestId: 'r-old', quotes: [], attachments: [] },
      answer: { ...editedTurn.answer, sequence: 7, parentRequestId: 'r-old' },
    })
    expect(await controller.editQuestion(saved.id, '新问题')).toBe(true)
    expect(records.get(saved.id)).toEqual(saved)
    expect(store.editQuestion).toHaveBeenCalledWith('c1', saved.id, '新问题', { quotes: [], attachments: [] })
    expect(controller.getSnapshot().conversations[0].branchPath).toEqual(['r-old', 'r-new'])
    expect(deps.stream.mock.calls.at(-1)[0].history.map(item => item.id)).toEqual(['u-old', 'a-old'])
    await controller.send('继续追问')
    expect([...records.values()].at(-2)).toMatchObject({ sequence: 8, parentRequestId: 'r-new' })
    expect(deps.stream.mock.calls.at(-1)[0].history.map(item => item.sequence)).toEqual([0, 1, 6, 7])
  })

  it('resumes the same pending local retry after both its receipt and the immediate read failed', async () => {
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    const write = store.messages.getMockImplementation()
    store.messages.mockRejectedValueOnce(new Error('首次写入失败')).mockRejectedValueOnce(new Error('补写失败'))
    await controller.send('没写入的问题')
    const failed = controller.getSnapshot().messages.at(-2)
    store.messages.mockImplementationOnce(async messages => {
      await write(messages)
      store.restore.mockRejectedValueOnce(new Error('回读超时'))
      throw new Error('重发响应丢失')
    })
    const onAccepted = vi.fn()
    expect(await controller.editQuestion(failed.id, '修改重发', { onAccepted })).toBe(false)
    expect(onAccepted).not.toHaveBeenCalled()
    expect([...records.values()].at(-1).status).toBe('pending')
    store.restore.mockResolvedValueOnce({ workspace, messages: [...records.values()], conversations: [
      { ...branchConversation, branchPath: ['r-old', failed.requestId] },
    ] })
    expect(await controller.editQuestion(failed.id, '修改重发', { onAccepted })).toBe(true)
    expect(store.editQuestion).not.toHaveBeenCalled()
    expect(onAccepted).toHaveBeenCalledTimes(1)
    expect(deps.stream).toHaveBeenCalledTimes(1)
    expect(deps.stream.mock.calls[0][0]).toMatchObject({ requestId: failed.requestId, input: '修改重发' })
    expect(controller.getSnapshot().conversations[0].branchPath).toEqual(['r-old', failed.requestId])
    expect([...records.values()].at(-1)).toMatchObject({ status: 'completed', content: '完成的回答' })
  })

  it('closes a recovered but unstarted edit before extending its branch with a different question', async () => {
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    const write = store.messages.getMockImplementation()
    store.editQuestion.mockImplementationOnce(async () => {
      await write([editedTurn.user, editedTurn.answer])
      store.restore.mockRejectedValueOnce(new Error('回读超时'))
      throw new Error('编辑响应丢失')
    })
    expect(await controller.editQuestion(oldUser.id, '新问题')).toBe(false)
    expect(deps.stream).not.toHaveBeenCalled()
    store.restore.mockResolvedValueOnce({ workspace, messages: [...records.values()], conversations: [
      { ...branchConversation, branchPath: editedTurn.branchPath },
    ] })
    await controller.send('恢复之后的提问')
    expect(records.get('a-new')).toMatchObject({ status: 'error' })
    expect([...records.values()].at(-2)).toMatchObject({ parentRequestId: 'r-new', sequence: 4 })
    expect(deps.stream).toHaveBeenCalledTimes(1)
    expect(deps.stream.mock.calls[0][0].history.map(item => item.id)).toEqual(['u-new', 'a-new'])
  })

  it('recovers a committed edit after its HTTP response is lost and finishes the server-assigned answer', async () => {
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    const write = store.messages.getMockImplementation()
    store.editQuestion.mockImplementationOnce(async () => {
      await write([editedTurn.user, editedTurn.answer])
      store.restore.mockResolvedValueOnce({ workspace, messages: [...records.values()], conversations: [
        { ...branchConversation, branchPath: editedTurn.branchPath },
      ] })
      throw new Error('编辑响应丢失')
    })
    const onAccepted = vi.fn()
    expect(await controller.editQuestion(oldUser.id, '新问题', { onAccepted })).toBe(true)
    expect(onAccepted).toHaveBeenCalledTimes(1)
    expect(store.editQuestion).toHaveBeenCalledTimes(1)
    expect(deps.stream.mock.calls[0][0]).toMatchObject({ requestId: 'r-new', history: [] })
    expect(records.get('a-new')).toMatchObject({ status: 'completed', content: '完成的回答' })
    await controller.send('继续问')
    expect([...records.values()].at(-2)).toMatchObject({ parentRequestId: 'r-new', sequence: 4 })
  })

  it('keeps a twice-unsaved lecture visible without seeding it into the edited answer or its follow-up', async () => {
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    store.messages.mockRejectedValueOnce(new Error('首次写入失败')).mockRejectedValueOnce(new Error('补写失败'))
    await controller.explainPage(1)
    expect([...records.keys()]).toEqual(['u-old', 'a-old'])
    const failed = controller.getSnapshot().messages.at(-1)
    expect(failed).toMatchObject({ kind: 'explain', status: 'error', error: '保存失败，内容未完成保存' })

    store.editQuestion.mockResolvedValueOnce(editedTurn)
    expect(await controller.editQuestion(oldUser.id, '新问题')).toBe(true)
    expect(deps.stream.mock.calls[0][0].history).toEqual([])
    await controller.send('追问')
    const followUp = deps.stream.mock.calls[1][0]
    expect(followUp.history.map(item => [item.id, item.sequence])).toEqual([['u-new', 2], ['a-new', 3]])
    expect([...records.values()].map(item => item.sequence)).toEqual([0, 1, 2, 3, 4, 5])
    expect([...records.values()].at(-2)).toMatchObject({ content: '追问', parentRequestId: 'r-new' })
    const { messages } = controller.getSnapshot()
    expect(messages.find(message => message.id === failed.id)).toMatchObject({ status: 'error', kind: 'explain' })
    expect(new Set(messages.map(item => item.sequence)).size).toBe(messages.length)
    await controller.explainPage(1)
    expect(controller.getSnapshot().messages.some(message => message.id === failed.id)).toBe(false)
    expect(controller.getSnapshot().messages.at(-1)).toMatchObject({ kind: 'explain', status: 'completed' })
  })

  it.each([
    ['empty', [], { id: 'c1' }, null],
    ['linear', [oldUser, oldAnswer], { id: 'c1' }, 'r-old'],
    ['branched', [oldUser, oldAnswer], branchConversation, 'r-old'],
  ])('does not make a twice-unsaved question the parent of a later submission in a %s chat', async (_name, existing, conversation, parent) => {
    const { controller, store, records, dependencies: deps } = await setup({}, existing, [conversation])
    store.messages.mockRejectedValueOnce(new Error('首次写入失败')).mockRejectedValueOnce(new Error('补写失败'))
    await controller.send('未落库的问题')
    const snapshot = controller.getSnapshot()
    const visible = visibleConversationMessages(snapshot.messages, snapshot.conversations[0])
    expect(visible.slice(-2)).toMatchObject([{ content: '未落库的问题' }, { status: 'error' }])
    expect(branchInfoForConversation(snapshot.messages, snapshot.conversations[0]).has(visible.at(-2).requestId)).toBe(false)
    await controller.send('存储恢复后的问题')
    const [user, answer] = [...records.values()].slice(-2)
    expect(user).toMatchObject({ content: '存储恢复后的问题', sequence: existing.length, parentRequestId: parent })
    expect(answer).toMatchObject({ status: 'completed', sequence: existing.length + 1 })
    expect(deps.stream).toHaveBeenCalledTimes(1)
    expect(deps.stream.mock.calls[0][0].history.map(item => item.id)).toEqual(existing.map(item => item.id))
    expect(controller.getSnapshot().conversations[0].branchPath).toEqual(parent ? [parent, user.requestId] : [user.requestId])
  })

  it('retries a local-only question as a first write, keeping its page, attachments and draft until saved', async () => {
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    store.messages.mockRejectedValueOnce(new Error('首次写入失败')).mockRejectedValueOnce(new Error('补写失败'))
    await controller.send('未落库的问题', 'question', { page: 2, quotes: [quote], attachments: ['shot-2'] })
    const failed = controller.getSnapshot().messages.at(-2)
    const onAccepted = vi.fn()
    store.messages.mockRejectedValueOnce(new Error('仍然不可写'))
    expect(await controller.editQuestion(failed.id, '重新发送', { onAccepted })).toBe(false)
    expect(onAccepted).not.toHaveBeenCalled()
    expect(deps.stream).not.toHaveBeenCalled()
    expect(await controller.editQuestion(failed.id, '重新发送', { onAccepted })).toBe(true)
    expect(onAccepted).toHaveBeenCalledTimes(1)
    expect(store.editQuestion).not.toHaveBeenCalled()
    expect(deps.stream.mock.calls[0][0]).toMatchObject({ pageNumber: 2, input: composeInput('重新发送', [quote]), attachments: ['shot-2'] })
    expect(deps.stream.mock.calls[0][0].history.map(item => item.id)).toEqual(['u-old', 'a-old'])
    expect(records.get(failed.id)).toMatchObject({ parentRequestId: 'r-old', sequence: 2, content: '重新发送' })
    expect(records.get(failed.id)).not.toHaveProperty('localOnly')
    expect(controller.getSnapshot().messages.at(-1)).toMatchObject({ status: 'completed', sequence: 3 })
    await controller.send('继续追问', 'question', { page: 2 })
    expect(controller.getSnapshot().messages.at(-2).parentRequestId).toBe(failed.requestId)
  })

  it('never retries an older failed edit against a different unsaved question in the same chat', async () => {
    const { controller, store, dependencies: deps } = await setup()
    store.messages.mockRejectedValue(new Error('不可写'))
    await controller.send('第一条未写入的问题')
    const first = controller.getSnapshot().messages[0]
    const second = controller.send('第二条未写入的问题')
    const stale = controller.editQuestion(first.id, '迟到的修改')
    await second
    expect(await stale).toBe(false)
    expect(store.messages).toHaveBeenCalledTimes(4)
    expect(controller.getSnapshot().messages[0].content).toBe('第二条未写入的问题')
    expect(deps.prepare).not.toHaveBeenCalled()
  })

  it('keeps a question whose terminal save succeeded in the actual path and model history', async () => {
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    store.messages.mockRejectedValueOnce(new Error('首次写入失败'))
    await controller.send('补写成功')
    const [user, answer] = [...records.values()].slice(-2)
    expect(answer).toMatchObject({ status: 'error', error: '首次写入失败' })
    expect(controller.getSnapshot().conversations[0].branchPath).toEqual(['r-old', user.requestId])
    await controller.send('下一问')
    expect([...records.values()].at(-2).parentRequestId).toBe(user.requestId)
    expect(deps.stream.mock.calls[0][0].history.map(item => item.id)).toEqual(['u-old', 'a-old', user.id, answer.id])
  })

  it('stops a pending edit only after the server supplies its branch and never starts its model', async () => {
    const saved = deferred()
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    store.editQuestion.mockReturnValueOnce(saved.promise)
    const onAccepted = vi.fn()
    const editing = controller.editQuestion(oldUser.id, '新问题', { onAccepted })
    const stopping = controller.stop()
    saved.resolve(editedTurn)
    await Promise.all([stopping, editing])
    expect(onAccepted).toHaveBeenCalledTimes(1)
    expect(deps.prepare).not.toHaveBeenCalled()
    expect(records.get('a-new')).toMatchObject({ status: 'stopped', content: '' })
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', conversations: [{ branchPath: ['r-new'] }] })
    await controller.send('接着问')
    expect(controller.getSnapshot().messages.at(-2).parentRequestId).toBe('r-new')
  })

  it('closes a chat during edit persistence without leaving or resurrecting a pending answer', async () => {
    const saved = deferred()
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation, { id: 'c2' }])
    store.editQuestion.mockReturnValueOnce(saved.promise)
    const editing = controller.editQuestion(oldUser.id, '新问题')
    const closing = controller.closeConversation('c1')
    const racing = controller.send('正在关闭')
    saved.resolve(editedTurn)
    await Promise.all([editing, closing, racing])
    expect(deps.prepare).not.toHaveBeenCalled()
    expect(store.messages.mock.calls[0][0][1]).toMatchObject({ id: 'a-new', status: 'stopped' })
    expect(store.messages.mock.invocationCallOrder[0]).toBeLessThan(store.deleteConversation.mock.invocationCallOrder[0])
    expect([...records.values()]).toEqual([])
    expect(controller.getSnapshot()).toMatchObject({ conversationId: 'c2', messages: [], questionPhases: {} })
  })

  it('keeps the stopped second question on the persisted path when stopped during the first save', async () => {
    const committed = deferred(), respond = deferred()
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    const save = store.messages.getMockImplementation()
    store.messages.mockImplementationOnce(async messages => {
      await save(messages)
      committed.resolve(messages[0].requestId)
      await respond.promise
    })
    const sending = controller.send('第二问')
    const second = await committed.promise
    const stopping = controller.stop()
    respond.resolve()
    await Promise.all([stopping, sending])
    const { messages, conversations } = controller.getSnapshot()
    expect(conversations[0].branchPath).toEqual(['r-old', second])
    expect(visibleConversationMessages(messages, conversations[0]).at(-1)).toMatchObject({ requestId: second, status: 'stopped' })
    expect([...records.values()].at(-1)).toMatchObject({ requestId: second, status: 'stopped' })
    expect(deps.prepare).not.toHaveBeenCalled()
    await controller.send('第三问')
    expect(controller.getSnapshot().messages.at(-2).parentRequestId).toBe(second)
    expect(deps.stream.mock.calls[0][0].history.map(message => message.content)).toContain('第二问')
  })

  it('stops the prior turn before switching and never appends a racing submission to the old parent', async () => {
    const started = deferred(), late = deferred(), selecting = deferred(), selected = deferred()
    const sibling = [editedTurn.user, { ...editedTurn.answer, status: 'completed', content: '新回答' }]
    const { controller, store, records, dependencies: deps } = await setup({}, [oldUser, oldAnswer, ...sibling], [branchConversation])
    deps.stream.mockImplementationOnce(async (_request, signal, text) => {
      started.resolve(signal)
      await late.promise
      text('迟到的回答')
    })
    store.selectBranch.mockImplementationOnce(() => { selecting.resolve(); return selected.promise })
    const sending = controller.send('生成中')
    const signal = await started.promise
    const switching = controller.selectBranch(oldUser.id, 'r-new')
    const immediate = controller.send('切换同时发送')
    await selecting.promise
    expect(signal.aborted).toBe(true)
    expect([...records.values()].at(-1)).toMatchObject({ status: 'stopped', content: '' })
    const raced = controller.send('选择尚未保存')
    const edit = controller.editQuestion(oldUser.id, '选择尚未保存时编辑')
    selected.resolve({ branchPath: ['r-new'] })
    late.resolve()
    await Promise.all([sending, switching, immediate, raced])
    expect(await edit).toBe(false)
    expect(store.editQuestion).not.toHaveBeenCalled()
    await controller.send('切换后追问')
    expect(deps.stream).toHaveBeenCalledTimes(2)
    expect(deps.stream.mock.calls.at(-1)[0].history.map(message => message.id)).toEqual(['u-new', 'a-new'])
    expect(controller.getSnapshot().messages.at(-2).parentRequestId).toBe('r-new')
    expect(controller.getSnapshot().conversations[0].branchPath).toEqual(['r-new', controller.getSnapshot().messages.at(-2).requestId])
  })

  it('releases a failed branch selection without changing the parent or blocking checkpoints', async () => {
    const { controller, store } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    store.selectBranch.mockRejectedValueOnce(new Error('选择失败'))
    expect(await controller.selectBranch(oldUser.id, 'r-new')).toBe(false)
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', error: '选择失败' })
    await controller.send('仍在原分支')
    expect(controller.getSnapshot().messages.at(-2).parentRequestId).toBe('r-old')
    await controller.checkpoint()
  })

  it('edits a question into a new branch, streams ancestor-only history and stores the answer budget', async () => {
    let streamed
    const { controller, store } = await setup({
      stream: vi.fn(async (request, _signal, text, _reasoning, _tools, budget) => {
        streamed = request
        budget({ usedTokens: 1234, contextWindow: 131_072, estimated: true })
        text('新回答')
      }),
    }, [oldUser, oldAnswer], [branchConversation])
    await controller.restore()
    vi.mocked(store.editQuestion).mockResolvedValue(editedTurn)

    expect(await controller.editQuestion('u-old', '新问题', { range: { before: 2, after: 3 } })).toBe(true)
    expect(store.editQuestion).toHaveBeenCalledWith('c1', 'u-old', '新问题', { quotes: [quote], attachments: ['shot-1'] })
    expect(streamed).toMatchObject({ requestId: 'r-new', conversationId: 'c1', attachments: ['shot-1'] })
    expect(streamed.input).toBe(composeInput('新问题', [quote]))
    expect(streamed.history).toEqual([])
    expect(controller.getSnapshot().conversations[0]).toMatchObject({ branchPath: ['r-new'] })
    const edited = controller.getSnapshot().messages.find(message => message.id === 'a-new')
    expect(edited).toMatchObject({ content: '新回答', status: 'completed', budget: { usedTokens: 1234, contextWindow: 131_072, estimated: true } })
    const saved = vi.mocked(store.messages).mock.calls.flatMap(([messages]) => messages)
    expect(saved.find(message => message.id === 'a-new')?.budget).toEqual({ usedTokens: 1234, contextWindow: 131_072, estimated: true })
  })

  it('resends attachment-only edits and consumes the draft only after persistence succeeds', async () => {
    const { controller, store, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    await controller.restore()
    const onAccepted = vi.fn()
    vi.mocked(store.editQuestion).mockRejectedValueOnce(new Error('保存失败'))
    expect(await controller.editQuestion('u-old', '旧问题', { quotes: [], attachments: ['shot-2'], onAccepted })).toBe(false)
    expect(onAccepted).not.toHaveBeenCalled()
    expect(controller.getSnapshot().messages).toHaveLength(2)
    expect(controller.getSnapshot().questionPhases).toEqual({})
    await controller.checkpoint()
    vi.mocked(store.editQuestion).mockResolvedValueOnce({
      ...editedTurn,
      user: { ...editedTurn.user, content: oldUser.content, quotes: [], attachments: ['shot-2'] },
    })
    await controller.editQuestion('u-old', '旧问题', { quotes: [], attachments: ['shot-2'], onAccepted })
    expect(onAccepted).toHaveBeenCalledTimes(1)
    expect(onAccepted.mock.invocationCallOrder[0]).toBeLessThan(deps.stream.mock.invocationCallOrder[0])
    expect(deps.stream.mock.calls[0][0]).toMatchObject({ input: '旧问题', attachments: ['shot-2'] })
    expect(controller.getSnapshot().messages.find(message => message.id === 'u-old')).toEqual(oldUser)
  })

  it('does not persist or consume a completely unchanged edit', async () => {
    const { controller, store } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    await controller.restore()
    const onAccepted = vi.fn()
    expect(await controller.editQuestion('u-old', ' 旧问题 ', { quotes: [quote], attachments: ['shot-1'], onAccepted })).toBe(false)
    expect(store.editQuestion).not.toHaveBeenCalled()
    expect(onAccepted).not.toHaveBeenCalled()
  })

  it('switches branches without calling the model and keeps the selected path', async () => {
    const { controller, store, dependencies: deps } = await setup({}, [oldUser, oldAnswer], [branchConversation])
    await controller.restore()
    vi.mocked(store.selectBranch).mockResolvedValue({ branchPath: ['r-old', 'r-child'] })
    expect(await controller.selectBranch('u-old', 'r-old')).toBe(true)
    expect(store.selectBranch).toHaveBeenCalledWith('c1', 'u-old', 'r-old')
    expect(controller.getSnapshot().conversations[0]).toMatchObject({ branchPath: ['r-old', 'r-child'] })
    expect(deps.stream).not.toHaveBeenCalled()
    expect(deps.prepare).not.toHaveBeenCalled()
  })

  it('derives visible messages and sibling positions from the selected branch', () => {
    const messages = [
      { ...oldUser },
      { ...oldAnswer },
      { ...oldUser, id: 'u-new', requestId: 'r-new', sequence: 2, content: '新问题' },
      { ...oldAnswer, id: 'a-new', requestId: 'r-new', sequence: 3, content: '新回答' },
      { ...oldUser, id: 'u-child', requestId: 'r-child', sequence: 4, parentRequestId: 'r-new', content: '追问' },
      { ...oldAnswer, id: 'a-child', requestId: 'r-child', sequence: 5, parentRequestId: 'r-new', content: '继续回答' },
      { ...oldAnswer, id: 'e-1', requestId: 'r-explain', kind: 'explain', conversationId: undefined, content: '讲解' },
    ]
    const conversation = { id: 'c1', createdAt: 1, branchPath: ['r-new', 'r-child'] }
    expect(visibleConversationMessages(messages, conversation).map(message => message.id))
      .toEqual(['u-new', 'a-new', 'u-child', 'a-child', 'e-1'])
    const info = branchInfoForConversation(messages, conversation)
    expect(info.get('r-old')).toEqual({ index: 0, requestIds: ['r-old', 'r-new'] })
    expect(info.get('r-new')).toEqual({ index: 1, requestIds: ['r-old', 'r-new'] })
    expect(info.get('r-child')).toEqual({ index: 0, requestIds: ['r-child'] })
    expect(withBranchInfo(messages, conversation).find(message => message.id === 'u-new'))
      .toMatchObject({ branch: { index: 1, requestIds: ['r-old', 'r-new'] } })
  })
})
