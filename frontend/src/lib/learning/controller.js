import { t } from '@/i18n/Index.js'
import { candidateHistory } from './context.js'
import { EXPLAIN_CONTEXT_PAGES } from './chat-settings.js'
import { validPage } from './types.js'
import { composeInput, storedQuotes } from './quotes.js'

/**
 * 讲解（explain，左侧讲解区显示聚焦页的讲解）与提问（question，右侧对话）是两条互不阻塞的生成通道：
 * 每条通道同一时间最多一个请求，讲解生成中仍可提问、发送与停止回答，反之亦然。
 *
 * @typedef {'idle'|'preparing'|'submitted'|'streaming'} Phase
 * @typedef {'explain'|'question'} Lane
 * @typedef {{ workspace: import('./types.js').Workspace|null, messages: import('./types.js').LearningMessage[],
 *   phase: Phase, phases: Record<Lane, Phase>, explainPage: number|null, error: string, ready: boolean }} LearningSnapshot
 *   `phase` 是汇总（任一通道在忙即非 idle），各通道状态看 `phases`；`explainPage` 是正在讲解的页。
 * @typedef {{ prepare(snapshot: Pick<import('./types.js').ChatRequest, 'documentId'|'pageNumber'|'totalPages'|'input'|'kind'>, signal: AbortSignal, range: { before: number, after: number }): Promise<Pick<import('./types.js').ChatRequest, 'currentPage'|'nearbyPages'>>,
 *   stream(request: import('./types.js').ChatRequest, signal: AbortSignal, text: (content: string) => void): Promise<void>,
 *   session?(): { id: string, title?: string }|null }} GenerationDependencies
 */

const SAVE_DELAY = 600

/** What the model sees for a stored message: quotes are part of a question's input. */
export function modelContent(message) {
  return message.role === 'user' && message.quotes?.length ? composeInput(message.content, message.quotes) : message.content
}

export class LearningController {
  constructor(store, dependencies, initial) {
    this.store = store
    this.dependencies = dependencies
    this.session = initial?.session ?? null
    this.snapshot = {
      workspace: null, messages: [], phase: 'idle', phases: { question: 'idle', explain: 'idle' }, explainPage: null, error: '', ready: false,
    }
    this.records = []
    this.listeners = new Set()
    this.writes = Promise.resolve()
    /** @type {Record<Lane, any>} 每条通道在途的请求。 */
    this.active = { question: null, explain: null }
    this.locked = false
    this.unsaved = false
    this.pendingPage = null
    if (initial) {
      this.records = initial.messages
      this.snapshot = { ...this.snapshot, ...initial, ready: true }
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
    /** 停止一条通道（默认右侧对话的提问）；不影响另一条。 */
    this.stop = (kind = 'question') => {
      const request = this.active[kind]
      if (!request) return Promise.resolve()
      request.valid = false
      request.abort.abort()
      return this.finalize(request, 'stopped')
    }
    this.stopAll = () => Promise.all([this.stop('question'), this.stop('explain')]).then(() => undefined)
  }

  scheduleSave() {
    clearTimeout(this.positionTimer)
    this.positionTimer = setTimeout(() => { void this.flushPosition() }, SAVE_DELAY)
  }

  publish(update) {
    this.snapshot = { ...this.snapshot, ...update }
    for (const listener of this.listeners) listener()
  }

  /** 写一条通道的状态，同时更新汇总 phase。 */
  publishLane(kind, phase, update = {}) {
    const phases = { ...this.snapshot.phases, [kind]: phase }
    const overall = phases.question !== 'idle' ? phases.question : phases.explain
    this.publish({ ...update, phases, phase: overall })
  }

  enqueue(operation) {
    const next = this.writes.then(operation)
    this.writes = next.catch(cause => {
      if (!(cause instanceof Error && cause.name === 'AbortError')) this.unsaved = true
    })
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
      this.publish({ ...restored, ready: true })
    } catch {
      this.publish({ ready: true, error: t('workbench.restoreFailed') })
    }
  }

  isCurrent(request) {
    return request.valid && this.active[request.kind] === request && this.snapshot.workspace?.documentId === request.documentId
  }

  replaceAnswer(request, status, error) {
    this.records = this.records.map(message => (message.id === request.answerId
      ? {
        ...message,
        content: request.content,
        status,
        ...(request.reasoning ? { reasoning: request.reasoning } : {}),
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
      if (this.isCurrent(request)) this.publishLane(request.kind, 'streaming', { messages: [...this.records] })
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
      if (this.active[request.kind] === request) {
        this.active[request.kind] = null
        this.publishLane(request.kind, 'idle', {
          messages: [...this.records], ...(request.kind === 'explain' ? { explainPage: null } : {}),
        })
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
   */
  async send(text, kind = 'question', options = {}) {
    const workspace = this.snapshot.workspace
    if (this.locked || !workspace || this.active[kind] || !this.snapshot.ready) return
    const page = options.page ?? workspace.currentPage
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
      id, kind, documentId: workspace.documentId, answerId: crypto.randomUUID(), valid: true, abort: new AbortController(), content: '', reasoning: '',
    }
    this.active[kind] = request
    const history = candidateHistory(this.records, page, workspace.documentId).map(message => ({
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
    const common = { documentId: workspace.documentId, pageNumber: page, kind, requestId: id }
    const user = {
      ...common, id: crypto.randomUUID(), sequence, role: 'user', content: text, status: 'completed',
      ...(quotes.length ? { quotes } : {}), ...(attachments.length ? { attachments } : {}),
    }
    const answer = { ...common, id: request.answerId, sequence: sequence + 1, role: 'assistant', content: '', status: 'pending' }
    this.records = [...this.records, user, answer]
    this.publishLane(kind, 'preparing', { error: '', ...(kind === 'explain' ? { explainPage: page } : {}) })
    try {
      await this.enqueue(() => this.store.messages([user, answer]))
      if (!this.isCurrent(request)) return
      this.publish({ messages: [...this.records] })
      const snapshot = { documentId: workspace.documentId, pageNumber: page, totalPages: workspace.totalPages, input, kind }
      const material = await this.dependencies.prepare(snapshot, request.abort.signal, kind === 'explain' ? EXPLAIN_CONTEXT_PAGES : options.range)
      if (!this.isCurrent(request)) return
      this.publishLane(kind, 'submitted')
      const session = this.dependencies.session?.() ?? this.session
      await this.dependencies.stream({
        sessionId: session?.id ?? '', ...(session?.title ? { sessionTitle: session.title } : {}),
        ...snapshot, requestId: id, ...material, history, ...(attachments.length ? { attachments } : {}),
      }, request.abort.signal, content => {
        if (!this.isCurrent(request)) return
        request.content = content
        this.scheduleFlush(request)
      }, reasoning => {
        if (!this.isCurrent(request)) return
        request.reasoning = typeof reasoning === 'string' ? reasoning : ''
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
