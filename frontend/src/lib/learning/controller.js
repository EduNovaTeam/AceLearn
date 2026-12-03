import { t } from '@/i18n/Index.js'
import { candidateHistory } from './context.js'
import { EXPLAIN_CONTEXT_PAGES } from './chat-settings.js'
import { validPage } from './types.js'
import { composeInput, storedQuotes } from './quotes.js'

/**
 * 讲解（explain，左侧讲解区显示聚焦页的讲解）与提问（question，右侧对话）是互不阻塞的生成通道：
 * 每一页的讲解各一条通道（不同页的讲解可以同时生成），每个对话（对话栏的标签页）各一条提问通道。
 * 每条通道同一时间最多一个请求，停止只影响自己的通道。
 *
 * 提问属于发送时打开的对话（消息带 conversationId），模型只看到本对话的问答与整个会话的讲解；
 * 讲解属于整个会话，各对话共享。
 *
 * @typedef {'idle'|'preparing'|'submitted'|'streaming'} Phase
 * @typedef {{ id: string, createdAt: number }} Conversation
 * @typedef {{ workspace: import('./types.js').Workspace|null, messages: import('./types.js').LearningMessage[],
 *   conversations: Conversation[], conversationId: string|null,
 *   phase: Phase, phases: { explain: Phase, question: Phase }, explainPhases: Record<number, Phase>,
 *   questionPhases: Record<string, Phase>, error: string, ready: boolean }} LearningSnapshot
 *   `phase` 是汇总（任一通道在忙即非 idle）；`phases.explain` 是任一页的讲解状态，`explainPhases` 列出正在讲解的页；
 *   `phases.question` 是打开的对话的提问状态，`questionPhases` 列出所有正在回答的对话。
 * @typedef {{ prepare(snapshot: Pick<import('./types.js').ChatRequest, 'documentId'|'pageNumber'|'totalPages'|'input'|'kind'>, signal: AbortSignal, range: { before: number, after: number }): Promise<Pick<import('./types.js').ChatRequest, 'currentPage'|'nearbyPages'>>,
 *   stream(request: import('./types.js').ChatRequest, signal: AbortSignal, text: (content: string) => void,
 *     reasoning?: (text: string) => void, tools?: (calls: import('./types.js').ToolCall[]) => void): Promise<void>,
 *   session?(): { id: string, title?: string }|null }} GenerationDependencies
 */

const SAVE_DELAY = 600

/** What the model sees for a stored message: quotes are part of a question's input. */
export function modelContent(message) {
  return message.role === 'user' && message.quotes?.length ? composeInput(message.content, message.quotes) : message.content
}

/** The conversation a session opens on: the one asked in last, else the first. */
function openingConversation(conversations, messages) {
  const latest = messages.reduce((found, message) => (message.conversationId && (!found || message.sequence > found.sequence) ? message : found), null)
  return conversations.find(item => item.id === latest?.conversationId)?.id ?? conversations[0]?.id ?? null
}

/** Phase fields from the pages being explained, the busy conversations and the open conversation. */
function phaseFields(explainPhases, questionPhases, conversationId) {
  const question = questionPhases[conversationId] ?? 'idle'
  const explain = Object.values(explainPhases)[0] ?? 'idle'
  const busy = Object.values(questionPhases)[0]
  return { phases: { explain, question }, explainPhases, questionPhases, phase: question !== 'idle' ? question : busy ?? explain }
}

/** A request's lane: one per explained page, one per conversation. */
const laneOf = (kind, key) => (kind === 'explain' ? `explain:${key}` : key)

export class LearningController {
  constructor(store, dependencies, initial) {
    this.store = store
    this.dependencies = dependencies
    this.session = initial?.session ?? null
    this.snapshot = {
      workspace: null, messages: [], conversations: [], conversationId: null, error: '', ready: false,
      ...phaseFields({}, {}, null),
    }
    this.records = []
    this.listeners = new Set()
    this.writes = Promise.resolve()
    /** @type {Map<string, any>} 每条通道在途的请求：键为 'explain' 或对话 id。 */
    this.active = new Map()
    this.locked = false
    this.unsaved = false
    this.pendingPage = null
    if (initial) {
      this.records = initial.messages
      this.snapshot = {
        ...this.snapshot, ...initial, conversationId: openingConversation(initial.conversations, initial.messages), ready: true,
      }
    }
    this.getSnapshot = () => this.snapshot
    this.subscribe = (callback) => {
      this.listeners.add(callback)
      return () => { this.listeners.delete(callback) }
    }
    this.reportError = (error) => this.publish({ error })
    this.explainPage = (page) => this.send('讲解本页', 'explain', { page })
    // The focused page is what questions are about; focusing never stops a running answer.
    this.focusPage = (page) => {
      const workspace = this.snapshot.workspace
      if (this.locked || !workspace || validPage(page, workspace.totalPages) === null || page === workspace.currentPage) return
      this.publish({ workspace: { ...workspace, currentPage: page } })
      this.pendingPage = { documentId: workspace.documentId, page }
      this.scheduleSave()
    }
    this.flushPosition = () => {
      clearTimeout(this.positionTimer)
      this.positionTimer = undefined
      const page = this.pendingPage
      this.pendingPage = null
      if (!page) return Promise.resolve()
      return this.enqueue(() => this.store.position(page.documentId, page.page))
        .catch(() => this.reportError(t('workbench.positionSaveFailed')))
        .then(() => undefined)
    }
    /** 停止一条通道：某一页的讲解（`key` 为页码），或某个对话（默认打开的对话）的提问；不影响其它通道。 */
    this.stop = (kind = 'question', key = this.snapshot.conversationId) => {
      const request = this.active.get(laneOf(kind, key))
      if (!request) return Promise.resolve()
      request.valid = false
      request.abort.abort()
      return this.finalize(request, 'stopped')
    }
    this.stopAll = () => Promise.all([...this.active.values()]
      .map(request => this.stop(request.kind, request.kind === 'explain' ? request.page : request.conversationId)))
      .then(() => undefined)
    /** 切换到另一个对话（标签页）；正在回答的对话在后台继续。 */
    this.selectConversation = (conversationId) => {
      if (conversationId === this.snapshot.conversationId || !this.snapshot.conversations.some(item => item.id === conversationId)) return
      this.publish({ conversationId, ...phaseFields(this.snapshot.explainPhases, this.snapshot.questionPhases, conversationId) })
    }
  }

  scheduleSave() {
    clearTimeout(this.positionTimer)
    this.positionTimer = setTimeout(() => { void this.flushPosition() }, SAVE_DELAY)
  }

  publish(update) {
    this.snapshot = { ...this.snapshot, ...update }
    for (const listener of this.listeners) listener()
  }

  /** 写一条通道的状态，同时更新打开的对话的状态与汇总 phase。 */
  publishLane(request, phase, update = {}) {
    const explainPhases = { ...this.snapshot.explainPhases }
    const questionPhases = { ...this.snapshot.questionPhases }
    const phases = request.kind === 'explain' ? explainPhases : questionPhases
    const key = request.kind === 'explain' ? request.page : request.conversationId
    if (phase === 'idle') delete phases[key]
    else phases[key] = phase
    this.publish({ ...update, ...phaseFields(explainPhases, questionPhases, update.conversationId ?? this.snapshot.conversationId) })
  }

  enqueue(operation) {
    const next = this.writes.then(operation)
    this.writes = next.catch(cause => {
      if (!(cause instanceof Error && cause.name === 'AbortError')) this.unsaved = true
    })
    return next
  }

  /** Runs after the queued writes like enqueue, but a failure is the caller's to undo: it leaves nothing unsaved. */
  sequence(operation) {
    const next = this.writes.then(operation)
    this.writes = next.catch(() => undefined)
    return next
  }

  setLocked(locked) { this.locked = locked }

  async checkpoint() {
    const saving = this.flushPosition()
    await this.stopAll()
    await saving
    await this.writes
    if (this.unsaved) throw new Error(t('workbench.saveFailedKeep'))
  }

  async restore() {
    try {
      const restored = await this.store.restore()
      this.records = restored.messages
      this.publish({ ...restored, conversationId: openingConversation(restored.conversations, restored.messages), ready: true })
    } catch {
      this.publish({ ready: true, error: t('workbench.restoreFailed') })
    }
  }

  /** 新开一个对话，排在最右边并打开它。 */
  async createConversation() {
    if (this.locked || !this.snapshot.ready) return
    const conversation = { id: crypto.randomUUID(), createdAt: Date.now() }
    this.publish({ conversations: [...this.snapshot.conversations, conversation] })
    this.selectConversation(conversation.id)
    try {
      await this.sequence(() => this.store.createConversation(conversation.id))
    } catch {
      const conversations = this.snapshot.conversations.filter(item => item.id !== conversation.id)
      const conversationId = this.snapshot.conversationId === conversation.id ? conversations.at(-1)?.id ?? null : this.snapshot.conversationId
      this.publish({ conversations, conversationId, ...phaseFields(this.snapshot.explainPhases, this.snapshot.questionPhases, conversationId) })
      this.reportError(t('chat.conversationCreateFailed'))
    }
  }

  /**
   * 关闭一个对话：先停止它正在生成的回答，再删除它的问答；打开的对话被关闭时改开它右边的（没有就左边的）。
   * 会话至少保留一个对话。
   */
  async closeConversation(conversationId) {
    if (this.locked || this.snapshot.conversations.length <= 1 || !this.snapshot.conversations.some(item => item.id === conversationId)) return
    await this.stop('question', conversationId)
    try {
      await this.sequence(() => this.store.deleteConversation(conversationId))
    } catch (cause) {
      this.reportError(cause instanceof Error && cause.message ? cause.message : t('chat.conversationCloseFailed'))
      return
    }
    const index = this.snapshot.conversations.findIndex(item => item.id === conversationId)
    const conversations = this.snapshot.conversations.filter(item => item.id !== conversationId)
    const open = this.snapshot.conversationId === conversationId
      ? (conversations[index] ?? conversations[index - 1]).id
      : this.snapshot.conversationId
    this.records = this.records.filter(message => message.conversationId !== conversationId)
    this.publish({
      conversations, conversationId: open, messages: [...this.records],
      ...phaseFields(this.snapshot.explainPhases, this.snapshot.questionPhases, open),
    })
  }

  isCurrent(request) {
    return request.valid && this.active.get(request.lane) === request && this.snapshot.workspace?.documentId === request.documentId
  }

  replaceAnswer(request, status, error) {
    this.records = this.records.map(message => (message.id === request.answerId
      ? {
        ...message,
        content: request.content,
        status,
        ...(request.reasoning ? { reasoning: request.reasoning } : {}),
        ...(request.tools?.length ? { tools: request.tools } : {}),
        ...(error ? { error } : {}),
      }
      : message))
    return this.records.find(message => message.id === request.answerId)
  }

  /** Batch UI refreshes while text or reasoning streams (storage writes stay throttled). */
  scheduleFlush(request) {
    if (request.timer) return
    request.timer = setTimeout(() => {
      request.timer = undefined
      void this.flush(request)
    }, 60)
  }

  async flush(request) {
    if (!this.isCurrent(request)) return
    const answer = this.replaceAnswer(request, 'streaming')
    try {
      await this.enqueue(() => this.store.messages([answer]))
      if (this.isCurrent(request)) this.publishLane(request, 'streaming', { messages: [...this.records] })
    } catch {
      if (this.isCurrent(request)) {
        request.abort.abort()
        this.reportError(t('workbench.answerSaveFailed'))
        await this.finalize(request, 'error', t('workbench.messageSaveFailed'))
      }
    }
  }

  finalize(request, status, error) {
    if (request.final) return request.final
    request.valid = false
    clearTimeout(request.timer)
    const answer = this.replaceAnswer(request, status, error)
    const round = this.records.filter(message => message.requestId === request.id)
      .map(message => (message.id === answer.id ? answer : message))
    request.final = this.enqueue(() => this.store.messages(round)).catch(() => {
      // A failed final write must never promote a regenerated lecture to the formal answer.
      this.replaceAnswer(request, status === 'completed' ? 'error' : status, t('workbench.messageSaveFailedIncomplete'))
      this.reportError(t('workbench.answerSaveFinalFailed'))
    }).then(() => {
      // 通道在最终保存完成后才释放：保存期间不能在同一通道再发起请求。
      if (this.active.get(request.lane) === request) {
        this.active.delete(request.lane)
        this.publishLane(request, 'idle', { messages: [...this.records] })
      }
    })
    return request.final
  }

  /**
   * @param {string} text
   * @param {'question'|'explain'} kind
   * @param {{ page?: number, quotes?: import('./quotes.js').Quote[], attachments?: string[], range?: { before: number, after: number } }} [options]
   *   page defaults to the focused page; quotes are stored with the question and prepended to its model input;
   *   attachments are the ids of uploaded screenshots, stored with the question and sent to the model with it;
   *   range is how many pages before / after the page go along with a question (「设置 → 对话」; explanations use 5 / 5).
   *   A question goes to the open conversation.
   */
  async send(text, kind = 'question', options = {}) {
    const workspace = this.snapshot.workspace
    const conversationId = this.snapshot.conversationId
    const page = options.page ?? workspace?.currentPage
    const lane = laneOf(kind, kind === 'explain' ? page : conversationId)
    if (this.locked || !workspace || !conversationId || this.active.has(lane) || !this.snapshot.ready) return
    if (validPage(page, workspace.totalPages) === null) return
    text = text.trim()
    const quotes = kind === 'question' ? storedQuotes(options.quotes) : []
    const attachments = kind === 'question' ? [...(options.attachments ?? [])] : []
    const input = composeInput(text, quotes)
    // The composer caps the question at 4000 characters; quotes come on top of that (the server bounds the total).
    if (!text || text.length > 4000) {
      this.reportError(t('workbench.invalidQuestion'))
      return
    }
    const id = crypto.randomUUID()
    const request = {
      id, kind, lane, page, conversationId, documentId: workspace.documentId, answerId: crypto.randomUUID(), valid: true,
      abort: new AbortController(), content: '', reasoning: '', tools: [],
    }
    this.active.set(lane, request)
    // The model sees this conversation's questions and the session's explanations.
    const thread = this.records.filter(message => message.kind === 'explain' || message.conversationId === conversationId)
    const history = candidateHistory(thread, page, workspace.documentId).map(message => ({
      id: message.id,
      documentId: message.documentId,
      sequence: message.sequence,
      role: message.role,
      pageNumber: message.pageNumber,
      kind: message.kind,
      content: modelContent(message),
      status: message.status,
      requestId: message.requestId,
      ...(message.error ? { error: message.error } : {}),
    }))
    const sequence = this.records.reduce((max, message) => Math.max(max, message.sequence), -1) + 1
    const common = {
      documentId: workspace.documentId, pageNumber: page, kind, requestId: id, ...(kind === 'question' ? { conversationId } : {}),
    }
    const user = {
      ...common, id: crypto.randomUUID(), sequence, role: 'user', content: text, status: 'completed',
      ...(quotes.length ? { quotes } : {}), ...(attachments.length ? { attachments } : {}),
    }
    const answer = { ...common, id: request.answerId, sequence: sequence + 1, role: 'assistant', content: '', status: 'pending' }
    this.records = [...this.records, user, answer]
    this.publishLane(request, 'preparing', { error: '' })
    try {
      await this.enqueue(() => this.store.messages([user, answer]))
      if (!this.isCurrent(request)) return
      this.publish({ messages: [...this.records] })
      const snapshot = { documentId: workspace.documentId, pageNumber: page, totalPages: workspace.totalPages, input, kind }
      const material = await this.dependencies.prepare(snapshot, request.abort.signal, kind === 'explain' ? EXPLAIN_CONTEXT_PAGES : options.range)
      if (!this.isCurrent(request)) return
      this.publishLane(request, 'submitted')
      const session = this.dependencies.session?.() ?? this.session
      await this.dependencies.stream({
        sessionId: session?.id ?? '', conversationId, ...(session?.title ? { sessionTitle: session.title } : {}),
        ...snapshot, requestId: id, ...material, history, ...(attachments.length ? { attachments } : {}),
      }, request.abort.signal, content => {
        if (!this.isCurrent(request)) return
        request.content = content
        this.scheduleFlush(request)
      }, reasoning => {
        if (!this.isCurrent(request)) return
        request.reasoning = typeof reasoning === 'string' ? reasoning : ''
        this.scheduleFlush(request)
      }, tools => {
        if (!this.isCurrent(request) || !Array.isArray(tools)) return
        request.tools = tools
        this.scheduleFlush(request)
      })
      if (this.isCurrent(request)) await this.finalize(request, 'completed')
    } catch (cause) {
      if (this.isCurrent(request)) {
        request.abort.abort()
        const error = cause instanceof Error ? cause.message : t('workbench.answerFailed')
        this.reportError(error)
        await this.finalize(request, 'error', error)
      }
    }
  }
}
