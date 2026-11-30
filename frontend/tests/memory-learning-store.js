// 测试用的内存学习存储：接口与 src/lib/storage/learning-store.js 的 LearningStore 一致，
// 行为对齐服务端 /api/learning/**（归属校验、改名校验、启动时把未完成的生成标为已停止、错误文案）。
const MISSING = '会话不存在或已被删除。'

const clone = value => structuredClone(value)

export class MemoryLearningStore {
  constructor() {
    this.sessions = new Map()
    this.workspaces = new Map()
    this.files = new Map()
    this.records = new Map()
    this.settings = { sidebarPinned: true, explanationPanel: null, chatPanel: null, translation: null }
  }

  async initialize() {
    for (const [id, message] of this.records) {
      if (['pending', 'streaming'].includes(message.status)) this.records.set(id, { ...message, status: 'stopped' })
    }
    return { settings: clone(this.settings), sessions: await this.listSessions() }
  }

  async listSessions() {
    return [...this.sessions.values()].map(clone)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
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
    return { session: clone(session), workspace: clone(workspace), messages: messages.map(clone) }
  }

  async readDocument(sessionId) {
    if (!this.files.has(sessionId)) throw new Error(MISSING)
    return this.files.get(sessionId)
  }

  async create(session, workspace, fileBlob) {
    this.sessions.set(session.id, clone(session))
    this.workspaces.set(session.id, { ...clone(workspace), sessionId: session.id })
    this.files.set(session.id, fileBlob)
    return clone(session)
  }

  async rename(sessionId, title) {
    title = String(title ?? '').trim()
    if (!title || title.length > 80) throw new Error('会话名称需为 1～80 个字符。')
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('会话不存在。')
    this.sessions.set(sessionId, { ...session, title, customTitle: true, updatedAt: Date.now() })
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

  async remove(sessionId) {
    const workspace = this.workspaces.get(sessionId)
    if (!workspace) throw new Error('会话不存在。')
    for (const [id, message] of this.records) if (message.documentId === workspace.documentId) this.records.delete(id)
    this.sessions.delete(sessionId)
    this.workspaces.delete(sessionId)
    this.files.delete(sessionId)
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
          this.records.set(message.id, clone(message))
        }
        if (messages.length) this.sessions.set(sessionId, { ...this.sessions.get(sessionId), updatedAt: Date.now() })
      },
    }
  }
}
