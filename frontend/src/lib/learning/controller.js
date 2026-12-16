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
 * @typedef {'idle'|'switching'|'preparing'|'submitted'|'streaming'} Phase
 * @typedef {{ id: string, createdAt: number, branchPath?: string[] }} Conversation
 * @typedef {{ workspace: import('./types.js').Workspace|null, messages: import('./types.js').LearningMessage[],
 *   conversations: Conversation[], conversationId: string|null,
 *   phase: Phase, phases: { explain: Phase, question: Phase }, explainPhases: Record<number, Phase>,
 *   questionPhases: Record<string, Phase>, error: string, ready: boolean, settling: boolean }} LearningSnapshot
 *   `phase` 是汇总（任一通道在忙即非 idle）；`phases.explain` 是任一页的讲解状态，`explainPhases` 列出正在讲解的页；
 *   `phases.question` 是打开的对话的提问状态，`questionPhases` 列出占用的对话（`switching` 仅切分支或关闭，不是生成）。
 *   `settling`：优雅检查点正在等待在途生成自然结束与落库；切换课件期间仍显示旧视图与「等待完成」提示。
 * @typedef {{ prepare(snapshot: Pick<import('./types.js').ChatRequest, 'documentId'|'pageNumber'|'totalPages'|'input'|'kind'>, signal: AbortSignal, range: { before: number, after: number }): Promise<Pick<import('./types.js').ChatRequest, 'currentPage'|'nearbyPages'|'getPageImage'>>,
 *   stream(request: import('./types.js').ChatRequest, signal: AbortSignal, text: (content: string) => void,
 *     reasoning?: (text: string) => void, tools?: (calls: import('./types.js').ToolCall[]) => void,
 *     budget?: (value: import('./types.js').ContextBudget) => void): Promise<void|'stopped'>,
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

function generationRequest(kind, conversationId, page, documentId) {
  return {
    kind, conversationId, page, documentId, lane: laneOf(kind, kind === 'explain' ? page : conversationId),
    abort: new AbortController(), valid: true, content: '',
  }
}

function sameQuestion(user, question, quotes, attachments) {
  return question === user.content.trim() && JSON.stringify(quotes) === JSON.stringify(storedQuotes(user.quotes))
    && JSON.stringify(attachments) === JSON.stringify(user.attachments ?? [])
}

/** A conversation's selected branch (root → leaf request ids), or null for a linear conversation. */
export function conversationBranchPath(conversation) {
  const path = conversation?.branchPath
  return Array.isArray(path) && path.length ? path : null
}

/**
 * The messages visible in a conversation: shared explanations plus the questions of its selected branch.
 * Without a branch tree (old sessions) every question is visible, as before.
 */
export function visibleConversationMessages(messages, conversation) {
  if (!conversation) return []
  const path = conversationBranchPath(conversation)
  if (!path) return messages.filter(message => message.kind === 'explain' || message.conversationId === conversation.id)
  const selected = new Set(path)
  return messages.filter(message => message.kind === 'explain'
    || (message.conversationId === conversation.id
      && (message.localOnly ? message.parentRequestId === path.at(-1) : selected.has(message.requestId))))
}

/**
 * Sibling groups for the user questions of a conversation: Map requestId → { index, requestIds }.
 * Branch indicator <index+1/requestIds.length>; empty for linear conversations.
 */
export function branchInfoForConversation(messages, conversation) {
  const info = new Map()
  if (!conversation || !conversationBranchPath(conversation)) return info
  const groups = new Map()
  for (const message of messages) {
    if (message.localOnly || message.kind !== 'question' || message.role !== 'user' || message.conversationId !== conversation.id) continue
    const key = message.parentRequestId ?? ''
    const turns = groups.get(key) ?? []
    if (!turns.some(turn => turn.requestId === message.requestId)) turns.push(message)
    groups.set(key, turns)
  }
  for (const turns of groups.values()) {
    const requestIds = turns.map(turn => turn.requestId)
    requestIds.forEach((requestId, index) => info.set(requestId, { index, requestIds }))
  }
  return info
}

/**
 * Copy of the messages with `branch: { index, requestIds }` added to user questions that have siblings.
 * Pass the conversation's full message list as `source` when `messages` is already filtered to the visible branch,
 * so hidden sibling branches still count in the <n/m> indicator.
 */
export function withBranchInfo(messages, conversation, source = messages) {
  const info = branchInfoForConversation(source, conversation)
  if (!info.size) return messages
  return messages.map((message) => {
    const branch = message.kind === 'question' && message.role === 'user' ? info.get(message.requestId) : null
    return branch ? { ...message, branch } : message
  })
}

export class LearningController {
  constructor(store, dependencies, initial) {
    this.store = store
    this.dependencies = dependencies
    this.session = initial?.session ?? null
    this.snapshot = {
      workspace: null, messages: [], conversations: [], conversationId: null, error: '', ready: false, settling: false,
      ...phaseFields({}, {}, null),
    }
    this.records = []
    // 首次写入和终态补写都失败的轮次只作界面提示，不占用持久化序号、父节点或模型历史。
    this.failedTurns = new Map()
    // 写入和回读均未收到响应时，保留可能已分配的序号，等本通道下次写入前核对。
    this.unconfirmed = new Map()
    this.listeners = new Set()
    this.writes = Promise.resolve()
    /** @type {Set<Promise<unknown>>} 在途的生成（提问、讲解、编辑提问）：优雅检查点等它们自然结束并落库。 */
    this.operations = new Set()
    /** @type {Map<string, any>} 每条通道的占用者：键为 'explain:页码' 或对话 id。 */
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
    // 每次生成都作为一个可等待的整体：优雅检查点等它们自然结束并落库，而不是中止它们。
    this.send = (text, kind, options) => this.track(() => this.sendRequest(text, kind, options))
    this.editQuestion = (messageId, text, options) => this.track(() => this.editQuestionRequest(messageId, text, options))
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
      // 切分支和关闭只占用通道，不是可停止的生成。
      if (!request?.abort) return Promise.resolve()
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

  /**
   * 记录一次生成（send / editQuestion）：返回的 promise 与生成本身一致，生成自然结束（含最终落库）后 settle。
   * 生成必须仍在调用线程里同步开始（界面在 send 返回后立刻读取阶段来消费引用与截图）。
   */
  track(work) {
    let running
    try {
      running = Promise.resolve(work())
    } catch (cause) {
      running = Promise.reject(cause)
    }
    this.operations.add(running)
    running.catch(() => {}).finally(() => { this.operations.delete(running) })
    return running
  }

  /** 等在途生成自然结束；优雅检查点期间已上锁，不会有新的生成加入。 */
  async settleGenerations() {
    while (this.operations.size) await Promise.allSettled([...this.operations])
  }

  /** Runs after the queued writes like enqueue, but a failure is the caller's to undo: it leaves nothing unsaved. */
  sequence(operation) {
    const next = this.writes.then(operation)
    this.writes = next.catch(() => undefined)
    return next
  }

  setLocked(locked) { this.locked = locked }

  /**
   * 检查点：切换课件前把阅读位置与在途写入落盘。
   * 默认（普通检查点）立即停止正在生成的回答；`{ graceful: true }` 则锁住不再受理新生成，
   * 让当前 prepare / 存储 / stream 全部自然结束、最终回答落库，再保存阅读位置与排队写入。
   * 两种情况都不会丢弃最终写入；落盘失败会抛出，调用方据此保留当前会话、阻止切换。
   * @param {{ graceful?: boolean }} [options]
   */
  async checkpoint(options = {}) {
    if (!options.graceful) {
      const saving = this.flushPosition()
      await this.stopAll()
      await saving
      await this.writes
      if (this.unsaved) throw new Error(t('workbench.saveFailedKeep'))
      return
    }
    const wasLocked = this.locked
    this.locked = true
    this.publish({ settling: true })
    try {
      await this.settleGenerations()
      await this.flushPosition()
      await this.writes
      if (this.unsaved) throw new Error(t('workbench.saveFailedKeep'))
    } finally {
      this.publish({ settling: false })
      this.locked = wasLocked
    }
  }

  async restore() {
    try {
      const restored = await this.store.restore()
      this.records = restored.messages
      this.failedTurns.clear()
      this.unconfirmed.clear()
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

  /** 排序不切换对话，与增删共用写队列。失败时只恢复顺序，不覆盖在途更新的分支或新对话。 */
  async reorderConversations(ids) {
    if (this.locked || !this.snapshot.ready) return
    await this.sequence(async () => {
      const before = this.snapshot.conversations
      const byId = new Map(before.map(item => [item.id, item]))
      // 增删可能排在本次操作之前。已经关闭的标签不复活，后来新增的仍排在右侧。
      const ordered = []
      for (const id of ids) {
        const item = byId.get(id)
        if (item) {
          ordered.push(item)
          byId.delete(id)
        }
      }
      ordered.push(...byId.values())
      if (ordered.every((item, i) => item === before[i])) return
      this.publish({ conversations: ordered })
      try {
        await this.store.reorderConversations(ordered.map(item => item.id))
      } catch (cause) {
        const rank = new Map(before.map((item, index) => [item.id, index]))
        const conversations = this.snapshot.conversations.slice().sort((a, b) =>
          (rank.get(a.id) ?? before.length) - (rank.get(b.id) ?? before.length))
        this.publish({ conversations, error: cause instanceof Error && cause.message ? cause.message : t('chat.conversationReorderFailed') })
      }
    })
  }

  /**
   * 先占住本对话再等写入。已有生成的停止落盘和本次变更按顺序入队，中间不开放发送。
   * 编辑或切分支尚未确认时不接受第二次变更；关闭可以排到它们之后，并停止待启动的编辑回答。
   */
  async changeConversation(conversationId, change, write, generation) {
    const current = this.active.get(conversationId)
    if (current?.change && (change !== 'close' || current.change === 'close')) return false
    if (current) void this.stop('question', conversationId)
    const request = generation ?? { kind: 'question', lane: conversationId, conversationId }
    request.change = change
    this.active.set(conversationId, request)
    const saving = this.sequence(write)
    this.publishLane(request, generation ? 'preparing' : 'switching', { error: '' })
    try {
      return await saving
    } catch (cause) {
      const fallback = change === 'close' ? 'chat.conversationCloseFailed' : 'workbench.storageFailed'
      this.reportError(cause instanceof Error && cause.message ? cause.message : t(fallback))
      return false
    } finally {
      // 只有已创建新分支的编辑继续持有通道，直到回答最终落盘。
      if (request.id) request.change = null
      else this.releaseLane(request)
    }
  }

  releaseLane(request) {
    if (this.active.get(request.lane) !== request) return
    this.active.delete(request.lane)
    this.publishLane(request, 'idle', { messages: this.viewMessages() })
  }

  /** 关闭后打开右边的对话（没有就左边的）；会话至少保留一个对话。 */
  async closeConversation(conversationId) {
    if (this.locked || this.snapshot.conversations.length <= 1 || !this.conversation(conversationId)) return
    await this.changeConversation(conversationId, 'close', async () => {
      await this.store.deleteConversation(conversationId)
      const index = this.snapshot.conversations.findIndex(item => item.id === conversationId)
      const conversations = this.snapshot.conversations.filter(item => item.id !== conversationId)
      const open = this.snapshot.conversationId === conversationId
        ? (conversations[index] ?? conversations[index - 1]).id
        : this.snapshot.conversationId
      this.records = this.records.filter(message => message.conversationId !== conversationId)
      this.failedTurns.delete(conversationId)
      this.unconfirmed.delete(conversationId)
      this.publish({
        conversations, conversationId: open, messages: this.viewMessages(),
        ...phaseFields(this.snapshot.explainPhases, this.snapshot.questionPhases, open),
      })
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
        ...(request.budget ? { budget: request.budget } : {}),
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
      if (this.isCurrent(request)) this.publishLane(request, 'streaming', { messages: this.viewMessages() })
    } catch {
      if (this.isCurrent(request)) {
        request.abort.abort()
        this.reportError(t('workbench.answerSaveFailed'))
        await this.finalize(request, 'error', t('workbench.messageSaveFailed'))
      }
    }
  }

  nextSequence() {
    let next = this.records.reduce((max, message) => Math.max(max, message.sequence), -1) + 1
    for (const pending of this.unconfirmed.values()) next = Math.max(next, pending.next)
    return next
  }

  /** 写入报错不代表事务回滚。只回读本轮，不用服务端旧快照覆盖其它通道的流式内容。 */
  async readUnconfirmed(lane) {
    const pending = this.unconfirmed.get(lane)
    const { conversations, messages } = await this.store.restore()
    const branchPath = conversationBranchPath(conversations.find(item => item.id === lane))
    // 普通发送按客户端生成的消息 id 核对；服务端编辑生成的新 id 只可能是该对话新选中的叶节点。
    const requestId = pending.user?.requestId ?? branchPath?.at(-1)
    const user = messages.find(item => item.requestId === requestId && item.role === 'user')
    const answer = messages.find(item => item.requestId === requestId && item.role === 'assistant')
    const matched = user && answer && (pending.user
      ? user.id === pending.user.id && answer.id === pending.answer.id
      : user.conversationId === lane && !this.records.some(item => item.id === user.id)
        && user.pageNumber === pending.original.pageNumber
        && (user.parentRequestId ?? null) === (pending.original.parentRequestId ?? null)
        && sameQuestion(user, pending.question, pending.quotes, pending.attachments))
    if (!matched) {
      this.unconfirmed.delete(lane)
      return null
    }
    return { user, answer, branchPath, requestId, changed: true }
  }

  async writeTurn(lane, user, answer) {
    try {
      await this.store.messages([user, answer])
      this.unconfirmed.delete(lane)
    } catch (cause) {
      this.unconfirmed.set(lane, { user, answer, next: answer.sequence + 1 })
      const saved = await this.readUnconfirmed(lane)
      if (!saved || saved.answer.status !== answer.status || saved.answer.sequence !== answer.sequence
        || !sameQuestion(saved.user, user.content, user.quotes ?? [], user.attachments ?? [])) throw cause
      this.unconfirmed.delete(lane)
    }
  }

  /** 离线期间无法确认落盘的轮次：先恢复实际父链，再决定是编辑已有提问还是首次提交。 */
  async reconcileTurn(request, retry) {
    const pending = this.unconfirmed.get(request.lane)
    const saved = await this.readUnconfirmed(request.lane)
    if (!saved) return
    const { user, branchPath } = saved
    let { answer } = saved
    if (answer.status === 'pending') {
      // 同一草稿再次提交时沿用已创建、尚未调用模型的轮次，不再多建一个同内容的兄弟分支。
      if (retry && retry.original.id === (pending.original ?? pending.user).id
        && sameQuestion(user, retry.question, retry.quotes, retry.attachments)) return saved
      // 上一次没有开始调用模型，不能留下孤立的 pending 阻塞分支操作。
      answer = { ...answer, status: 'error', error: t('workbench.messageSaveFailedIncomplete') }
      await this.store.messages([answer])
    }
    this.appendTurn(request, user, answer, branchPath)
  }

  /** 每条通道最近一次未写入的尝试排在已保存消息之后；只给视图副本分配临时顺序。 */
  viewMessages() {
    if (!this.failedTurns.size) return this.records
    const messages = [...this.records]
    let sequence = this.nextSequence()
    for (const { user, answer, status, error } of this.failedTurns.values()) {
      messages.push({ ...user, sequence: sequence++, localOnly: true }, { ...answer, sequence: sequence++, localOnly: true, status, error })
    }
    return messages
  }

  appendTurn(request, user, answer, branchPath) {
    this.unconfirmed.delete(request.lane)
    this.failedTurns.delete(request.lane)
    this.records = [...this.records, user, answer]
    if (branchPath) this.setBranchPath(request.conversationId, branchPath)
    else this.publish({ messages: this.viewMessages() })
  }

  finalize(request, status, error) {
    if (request.final) return request.final
    request.valid = false
    clearTimeout(request.timer)
    // 可能在首次写入完成前就点了停止。等那次写入合入消息、路径与编辑获得的 id，再保存终态。
    request.final = this.enqueue(async () => {
      if (!request.id) return // 编辑未建分支，没有待收尾的回答。
      // 首次保存失败后，排在终态写入之前的编辑可能已占用这对序号。
      if (request.unwritten) {
        const { user, answer, branch } = request.unwritten
        const sequence = this.nextSequence()
        const question = { ...user, sequence }
        const terminal = { ...answer, sequence: sequence + 1, status, ...(error ? { error } : {}) }
        await this.writeTurn(request.lane, question, terminal)
        this.appendTurn(request, question, terminal, branch && [...branch, request.id])
        return
      }
      this.replaceAnswer(request, status, error)
      await this.store.messages(this.records.filter(message => message.requestId === request.id))
    }).catch(() => {
      // A failed final write must never promote a regenerated lecture to the formal answer.
      const incomplete = t('workbench.messageSaveFailedIncomplete')
      if (request.unwritten) this.failedTurns.set(request.lane, { ...request.unwritten, status, error: incomplete })
      else this.replaceAnswer(request, status === 'completed' ? 'error' : status, incomplete)
      this.reportError(t('workbench.answerSaveFinalFailed'))
    }).then(() => this.releaseLane(request))
    return request.final
  }

  conversation(conversationId) {
    return this.snapshot.conversations.find(item => item.id === conversationId) ?? null
  }

  /** Persist the selected branch locally: the visible thread and branch indicator are derived from it. */
  setBranchPath(conversationId, path) {
    const conversations = this.snapshot.conversations.map(item => (
      item.id === conversationId ? { ...item, branchPath: [...path] } : item))
    this.publish({ conversations, messages: this.viewMessages() })
  }

  /** Model history payload: only the caller-selected messages (visible branch) reach the transport. */
  historyFor(thread, workspace, page) {
    return candidateHistory(thread, page, workspace.documentId).map(message => ({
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
  }

  /** Prepare page material then stream one answer; shared by a new question and an edited question. */
  async streamRequest(request, { input, range, history, attachments = [] }) {
    const workspace = this.snapshot.workspace
    this.publishLane(request, 'preparing', { error: '' })
    try {
      const snapshot = {
        documentId: workspace.documentId, pageNumber: request.page, totalPages: workspace.totalPages, input, kind: request.kind,
      }
      const material = await this.dependencies.prepare(snapshot, request.abort.signal,
        request.kind === 'explain' ? EXPLAIN_CONTEXT_PAGES : range)
      if (!this.isCurrent(request)) return
      this.publishLane(request, 'submitted')
      const session = this.dependencies.session?.() ?? this.session
      const outcome = await this.dependencies.stream({
        sessionId: session?.id ?? '', conversationId: request.conversationId,
        ...(session?.title ? { sessionTitle: session.title } : {}),
        ...snapshot, requestId: request.id, ...material, history, ...(attachments.length ? { attachments } : {}),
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
      }, budget => {
        if (!this.isCurrent(request) || !budget || typeof budget !== 'object') return
        const usedTokens = Number(budget.usedTokens)
        const contextWindow = Number(budget.contextWindow)
        if (!Number.isFinite(usedTokens) || !Number.isFinite(contextWindow) || usedTokens <= 0 || contextWindow <= 0) return
        request.budget = {
          usedTokens: Math.trunc(usedTokens), contextWindow: Math.trunc(contextWindow), estimated: Boolean(budget.estimated),
        }
        this.scheduleFlush(request)
      })
      if (this.isCurrent(request)) await this.finalize(request, outcome === 'stopped' ? 'stopped' : 'completed')
    } catch (cause) {
      if (this.isCurrent(request)) {
        request.abort.abort()
        const error = cause instanceof Error ? cause.message : t('workbench.answerFailed')
        this.reportError(error)
        await this.finalize(request, 'error', error)
      }
    }
  }

  async persistEdit(conversationId, edit) {
    const { original, question, quotes, attachments } = edit
    if (original.localOnly && !this.records.some(item => item.id === original.id)) {
      // 原提问没有落库，修改后按首次提问写入。先前排队的写入可能已替换这条失败提示。
      const failed = this.failedTurns.get(conversationId)
      if (failed?.user.id !== original.id) return null
      const sequence = this.nextSequence()
      const user = { ...failed.user, sequence, content: question, quotes, attachments }
      const answer = { ...failed.answer, sequence: sequence + 1 }
      await this.writeTurn(conversationId, user, answer)
      return { changed: true, requestId: user.requestId, user, answer, branchPath: [...failed.branch, user.requestId] }
    }
    try {
      return await this.store.editQuestion(conversationId, original.id, question, { quotes, attachments })
    } catch (cause) {
      this.unconfirmed.set(conversationId, { ...edit, next: this.nextSequence() + 2 })
      const result = await this.readUnconfirmed(conversationId)
      if (result?.answer.status !== 'pending') throw cause
      return result
    }
  }

  /**
   * 编辑一条已发送的提问：沿用原页码，用编辑后的文字、引用和截图生成新分支；旧轮和后续仍可切回。
   * 完全未变、文字为空或超长时不建分支；只有持久化成功后才通知调用方清理草稿。
   * @param {string} messageId 那条 user 提问消息的 id（不是 requestId）
   * @param {string} text 新文字
   * @param {{ range?: { before: number, after: number }, quotes?: object[], attachments?: string[], onAccepted?: () => void }} [options]
   */
  async editQuestionRequest(messageId, text, options = {}) {
    const workspace = this.snapshot.workspace
    if (this.locked || !this.snapshot.ready || !workspace) return false
    const original = this.snapshot.messages.find(message => message.id === messageId
      && message.kind === 'question' && message.role === 'user')
    const conversationId = original?.conversationId
    if (!original || !conversationId) return false
    if (!this.conversation(conversationId)) return false
    if (validPage(original.pageNumber, workspace.totalPages) === null) {
      this.reportError(t('chat.editPageMissing'))
      return false
    }
    const question = String(text ?? '').trim()
    if (!question || question.length > 4000) {
      this.reportError(t('workbench.invalidQuestion'))
      return false
    }
    const quotes = storedQuotes(options.quotes ?? original.quotes)
    const selectedAttachments = options.attachments ?? original.attachments ?? []
    if (sameQuestion(original, question, quotes, selectedAttachments)) return false
    const request = generationRequest('question', conversationId, original.pageNumber, workspace.documentId)
    const edited = await this.changeConversation(conversationId, 'edit', async () => {
      const edit = { original, question, quotes, attachments: selectedAttachments }
      const resumed = this.unconfirmed.has(conversationId) ? await this.reconcileTurn(request, edit) : null
      const result = resumed ?? await this.persistEdit(conversationId, edit)
      if (!result?.changed || !result.requestId || !result.user || !result.answer) return false
      const { user, answer } = result
      const branchPath = Array.isArray(result.branchPath) && result.branchPath.length ? result.branchPath : [result.requestId]
      request.id = user.requestId
      request.answerId = answer.id
      // 在同一写队列里合入序号，后面的讲解和其它对话才能接着分配。
      this.appendTurn(request, user, answer, branchPath)
      return { user, branchPath }
    }, request)
    if (!edited) return false
    options.onAccepted?.()
    if (!this.isCurrent(request)) return true
    // 新分支的祖先才是模型历史：被编辑的旧轮与隐藏分支都不带（根提问的祖先为空）。
    const ancestorIds = new Set(edited.branchPath.slice(0, -1))
    const thread = this.records.filter(message => message.kind === 'explain'
      || (message.conversationId === conversationId && ancestorIds.has(message.requestId)))
    const history = this.historyFor(thread, workspace, request.page)
    const attachments = edited.user.attachments ?? []
    const input = composeInput(question, edited.user.quotes ?? [])
    await this.streamRequest(request, { input, range: options.range, history, attachments })
    return true
  }

  /**
   * 在某个提问位置切换兄弟分支（服务端恢复目标最近的合法后代）；只写选择，不调用模型。
   * 该对话有在写的回答时先停止，避免在飞续写跨分支。
   */
  async selectBranch(messageId, requestId) {
    if (this.locked || !this.snapshot.ready || !requestId) return false
    const message = this.records.find(item => item.id === messageId && item.kind === 'question' && item.role === 'user')
    const conversationId = message?.conversationId
    if (!message || !conversationId || !this.conversation(conversationId)) return false
    return this.changeConversation(conversationId, 'select', async () => {
      if (this.unconfirmed.has(conversationId)) await this.reconcileTurn({ lane: conversationId, conversationId })
      const result = await this.store.selectBranch(conversationId, message.id, requestId)
      if (!Array.isArray(result?.branchPath) || !result.branchPath.length) return false
      this.setBranchPath(conversationId, result.branchPath)
      return true
    })
  }

  /**
   * @param {string} text
   * @param {'question'|'explain'} kind
   * @param {{ page?: number, quotes?: import('./quotes.js').Quote[], attachments?: string[], range?: { before: number, after: number } }} [options]
   *   page defaults to the focused page; quotes are stored with the question and prepended to its model input;
   *   attachments are the ids of uploaded screenshots, stored with the question and sent to the model with it;
   *   range is how many pages before / after the page go along with a question (「设置 → 对话」; explanations use 5 / 5).
   *   A question goes to the open conversation; with a branch tree it is appended to the selected leaf.
   */
  async sendRequest(text, kind = 'question', options = {}) {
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
    const request = generationRequest(kind, conversationId, page, workspace.documentId)
    this.active.set(lane, request)
    const saving = this.enqueue(async () => {
      if (this.unconfirmed.has(lane)) await this.reconcileTurn(request)
      const conversation = this.conversation(conversationId)
      const thread = visibleConversationMessages(this.records, conversation)
      const history = this.historyFor(thread, workspace, page)
      const branch = kind === 'question' ? conversationBranchPath(conversation)
        ?? thread.filter(message => message.kind === 'question' && message.role === 'user').map(message => message.requestId) : null
      const sequence = this.nextSequence()
      request.id = crypto.randomUUID()
      request.answerId = crypto.randomUUID()
      const common = {
        documentId: workspace.documentId, pageNumber: page, kind, requestId: request.id,
        ...(branch ? { conversationId, parentRequestId: branch.at(-1) ?? null } : {}),
      }
      const user = {
        ...common, id: crypto.randomUUID(), sequence, role: 'user', content: text, status: 'completed',
        ...(quotes.length ? { quotes } : {}), ...(attachments.length ? { attachments } : {}),
      }
      const answer = { ...common, id: request.answerId, sequence: sequence + 1, role: 'assistant', content: '', status: 'pending' }
      try {
        await this.writeTurn(lane, user, answer)
      } catch (cause) {
        request.unwritten = { user, answer, branch }
        throw cause
      }
      // 即使在等待写入时停止，服务端也已选中新叶，下一问必须接在它后面。
      this.appendTurn(request, user, answer, branch && [...branch, request.id])
      return history
    })
    this.publishLane(request, 'preparing', { error: '' })
    try {
      const history = await saving
      if (!this.isCurrent(request)) return
      await this.streamRequest(request, { input, range: options.range, history, attachments })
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
