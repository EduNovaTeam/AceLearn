// 测试用的内存学习存储：接口与 src/lib/storage/learning-store.js 的 LearningStore 一致，
// 行为对齐服务端 /api/learning/**（归属校验、改名校验、启动时把未完成的生成标为已停止、错误文案；
// 新会话自带一个与会话同 id 的对话，关闭对话删除它的问答，最后一个对话不能关闭；
// 课件来源 `{ path }` 只记路径、`{ blob }` 存副本，loseFile 模拟磁盘上的课件被移走）。
const MISSING = '会话不存在或已被删除。'
const CONVERSATION_MISSING = '对话不存在或已被关闭。'

const clone = value => structuredClone(value)

export class MemoryLearningStore {
  constructor() {
    this.sessions = new Map()
    this.workspaces = new Map()
    this.files = new Map()
    /** Sessions whose document file is gone (loseFile). */
    this.missing = new Set()
    this.records = new Map()
    /** sessionId → [{ id, createdAt }] */
    this.conversations = new Map()
    this.settings = {
      sidebarPinned: true, sidebarPosition: 'left', explanationPanel: null, chatPanel: null, translation: null, lastSessionId: null,
    }
  }

  async initialize() {
    for (const [id, message] of this.records) {
      if (['pending', 'streaming'].includes(message.status)) this.records.set(id, { ...message, status: 'stopped' })
    }
    return { settings: clone(this.settings), sessions: await this.listSessions() }
  }

  /** 课件标签保持 position 顺序（新建的在最后，拖动后由 reorder 写入），不随回答更新而跳动。 */
  async listSessions() {
    const used = new Set([...this.records.values()].map(message => message.documentId))
    return [...this.sessions.values()]
      .map(session => ({ ...clone(session), used: used.has(this.workspaces.get(session.id)?.documentId) }))
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id.localeCompare(b.id))
  }

  /** 排序写入：ids 必须恰好包含全部会话（同服务端），过期列表会被拒绝而不是覆盖。 */
  async reorder(ids) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
      throw new Error('标签顺序无效。')
    }
    const current = [...this.sessions.keys()]
    if (current.length !== ids.length || current.some(id => !ids.includes(id))) {
      throw new Error('会话列表已变化，请重新排序。')
    }
    ids.forEach((id, position) => {
      this.sessions.set(id, { ...this.sessions.get(id), position })
    })
    return this.listSessions()
  }

  async search(query) {
    const q = String(query ?? '').trim().toLowerCase()
    return (await this.listSessions()).filter(session => session.title.toLowerCase().includes(q))
  }

  async readSession(sessionId) {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error(MISSING)
    const workspace = this.workspaces.get(sessionId)
    const messages = [...this.records.values()].filter(message => message.documentId === workspace.documentId)
      .sort((a, b) => a.sequence - b.sequence)
    return {
      session: { ...clone(session), used: messages.length > 0 },
      workspace: { ...clone(workspace), fileMissing: this.missing.has(sessionId) },
      conversations: clone(this.conversations.get(sessionId)), messages: messages.map(clone),
    }
  }

  async readDocument(sessionId) {
    if (!this.files.has(sessionId)) throw new Error(MISSING)
    if (this.missing.has(sessionId)) throw new Error('找不到课件文件，它可能已被移动、改名或删除。')
    return this.files.get(sessionId)
  }

  async create(session, workspace, source) {
    const position = [...this.sessions.values()]
      .reduce((max, item) => Math.max(max, item.position ?? -1), -1) + 1
    this.sessions.set(session.id, { ...clone(session), fileType: workspace.fileType, used: false, position })
    this.workspaces.set(session.id, { ...clone(workspace), sessionId: session.id, filePath: source.path ?? null })
    this.files.set(session.id, source.blob ?? new Blob([`file at ${source.path}`]))
    this.conversations.set(session.id, [{ id: session.id, createdAt: session.createdAt }])
    return clone(session)
  }

  /** Test helper: the document file of a session is moved away on disk. */
  loseFile(sessionId) {
    this.missing.add(sessionId)
  }

  async relink(sessionId, source) {
    const workspace = this.workspaces.get(sessionId)
    if (!workspace) throw new Error(MISSING)
    this.workspaces.set(sessionId, { ...workspace, filePath: source.path ?? null })
    this.files.set(sessionId, source.blob ?? new Blob([`file at ${source.path}`]))
    this.missing.delete(sessionId)
    return { ...clone(this.workspaces.get(sessionId)), fileMissing: false }
  }

  async pages(sessionId, totalPages) {
    const workspace = this.workspaces.get(sessionId)
    if (!workspace) throw new Error(MISSING)
    this.workspaces.set(sessionId, { ...workspace, totalPages, currentPage: Math.min(workspace.currentPage, totalPages) })
  }

  async sidebarPosition(sidebarPosition) {
    this.settings = { ...this.settings, sidebarPosition }
  }

  async pin(sidebarPinned) {
    this.settings = { ...this.settings, sidebarPinned }
  }

  async panel(key, value) {
    this.settings = { ...this.settings, [key]: clone(value) }
  }

  async translation(value) {
    this.settings = { ...this.settings, translation: clone(value) }
  }

  async lastSession(sessionId) {
    this.settings = { ...this.settings, lastSessionId: sessionId }
  }

  async remove(sessionId) {
    const workspace = this.workspaces.get(sessionId)
    if (!workspace) throw new Error('会话不存在。')
    for (const [id, message] of this.records) if (message.documentId === workspace.documentId) this.records.delete(id)
    this.sessions.delete(sessionId)
    this.workspaces.delete(sessionId)
    this.files.delete(sessionId)
    this.conversations.delete(sessionId)
  }

  scoped(sessionId) {
    const owned = (documentId) => {
      if (!this.sessions.has(sessionId)) throw new Error(MISSING)
      if (this.workspaces.get(sessionId).documentId !== documentId) throw new Error('消息不属于当前会话。')
    }
    return {
      restore: () => this.readSession(sessionId),
      position: async (documentId, currentPage) => {
        owned(documentId)
        this.workspaces.set(sessionId, { ...this.workspaces.get(sessionId), currentPage })
      },
      messages: async (messages) => {
        for (const message of messages) {
          owned(message.documentId)
          if (message.conversationId && !this.conversations.get(sessionId).some(item => item.id === message.conversationId)) {
            throw new Error(CONVERSATION_MISSING)
          }
          this.records.set(message.id, clone(message))
        }
        if (messages.length) this.sessions.set(sessionId, { ...this.sessions.get(sessionId), updatedAt: Date.now() })
      },
      createConversation: async (id) => {
        if (!this.sessions.has(sessionId)) throw new Error(MISSING)
        this.conversations.set(sessionId, [...this.conversations.get(sessionId), { id, createdAt: Date.now() }])
      },
      reorderConversations: async (ids) => {
        const stored = new Map(this.conversations.get(sessionId).map(item => [item.id, item]))
        this.conversations.set(sessionId, ids.map(id => stored.get(id)))
      },
      deleteConversation: async (id) => {
        const conversations = this.conversations.get(sessionId) ?? []
        if (!conversations.some(item => item.id === id)) throw new Error(CONVERSATION_MISSING)
        if (conversations.length <= 1) throw new Error('会话至少要保留一个对话。')
        this.conversations.set(sessionId, conversations.filter(item => item.id !== id))
        for (const [messageId, message] of this.records) if (message.conversationId === id) this.records.delete(messageId)
      },
    }
  }
}
