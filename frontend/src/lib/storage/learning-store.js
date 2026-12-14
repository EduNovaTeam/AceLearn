// 学习数据存储：会话、课件原件、消息与布局偏好都保存在本机服务端数据库（/api/learning/**）；
// 浏览器只保留打开中的会话。
import { apiCall } from '@/api/http.js'
import { t } from '@/i18n/Index.js'
import { CHAT_PANEL, EXPLANATION_PANEL, panelPreferences } from '../layout/panels.js'

const PANELS = { chatPanel: CHAT_PANEL, explanationPanel: EXPLANATION_PANEL }
/** 生成中的回答每 60ms 刷新一次界面；落库最多每秒一次，最终状态总是立即写入。 */
export const STREAMING_SAVE_INTERVAL = 1000
/** 课件不限大小：读取与上传不套用默认的 30 秒请求超时。 */
const FILE_TRANSFER = { timeout: 0 }

export function newSession(title) {
  const now = Date.now()
  return { id: crypto.randomUUID(), title, customTitle: false, createdAt: now, updatedAt: now }
}

/** 一次存储请求：成功返回响应体，失败抛出带服务端（已本地化）文案的 Error。 */
function call(method, url, options = {}) {
  return apiCall(method, url, options, t('workbench.storageFailed'))
}

const sessionPath = sessionId => `/api/learning/sessions/${encodeURIComponent(sessionId)}`

export class LearningStore {
  /** 应用启动：偏好与会话列表；服务端顺带把上次没写完的生成标为已停止。 */
  async initialize() {
    const { settings, sessions } = await call('get', '/api/learning/state')
    return { settings, sessions }
  }

  async listSessions() {
    return (await call('get', '/api/learning/sessions')).sessions
  }

  /** 侧栏搜索：空查询为最近会话，否则匹配会话名、课件文件名与消息正文。 */
  async search(query) {
    return (await call('get', '/api/learning/sessions/search', { params: { q: String(query ?? '') } })).rows
  }

  /** 打开会话：会话、课件信息、对话（对话栏的标签页，从左到右）与全部消息。 */
  async readSession(sessionId) {
    const { session, workspace, conversations, messages } = await call('get', sessionPath(sessionId))
    return { session, workspace, conversations, messages }
  }

  /** 课件原件（会话记录的磁盘路径上的文件，或数据目录里的副本）。 */
  async readDocument(sessionId) {
    return call('get', `${sessionPath(sessionId)}/file`, { responseType: 'blob', ...FILE_TRANSFER })
  }

  /**
   * 新建会话。`source` 为 `{ path }`（桌面版：只记录课件在磁盘上的路径）或 `{ blob }`（浏览器：上传一份副本）。
   */
  async create(session, workspace, source) {
    const meta = {
      id: session.id,
      title: session.title,
      documentId: workspace.documentId,
      fileName: workspace.fileName,
      fileType: workspace.fileType,
      totalPages: workspace.totalPages,
    }
    if (source.path) return (await call('post', '/api/learning/sessions', { data: { session: meta, filePath: source.path } })).session
    const form = new FormData()
    form.append('session', JSON.stringify(meta))
    form.append('file', source.blob, workspace.fileName)
    return (await call('post', '/api/learning/sessions', { data: form, ...FILE_TRANSFER })).session
  }

  /** 找不到课件文件时重新选择（同一种类型）。 */
  async relink(sessionId, source) {
    if (source.path) return (await call('put', `${sessionPath(sessionId)}/file`, { data: { filePath: source.path } })).workspace
    const form = new FormData()
    form.append('file', source.blob)
    return (await call('put', `${sessionPath(sessionId)}/file`, { data: form, ...FILE_TRANSFER })).workspace
  }

  /** 课件页数变了（文件被修改过）：按实际页数保存。 */
  async pages(sessionId, totalPages) {
    await call('put', `${sessionPath(sessionId)}/pages`, { data: { totalPages } })
  }

  async reorder(ids) {
    return (await call('put', '/api/learning/sessions/order', { data: { ids } })).sessions
  }

  async pin(sidebarPinned) {
    await call('put', '/api/learning/settings', { data: { sidebarPinned } })
  }

  async sidebarPosition(sidebarPosition) {
    await call('put', '/api/learning/settings', { data: { sidebarPosition } })
  }

  /** Saves one side panel's preferences (`chatPanel` / `explanationPanel`). */
  async panel(key, value) {
    const spec = PANELS[key]
    if (!spec) throw new Error(`unknown panel: ${key}`)
    await call('put', '/api/learning/settings', { data: { [key]: panelPreferences(value, spec) } })
  }

  /** Saves the 「一键翻译」 settings (show original, source and target language). */
  async translation(value) {
    await call('put', '/api/learning/settings', { data: { translation: value } })
  }

  /** Remembers where the app is (an open session, or null for the new-session page) for 「启动时恢复上次的会话」. */
  async lastSession(sessionId) {
    await call('put', '/api/learning/settings', { data: { lastSessionId: sessionId } })
  }

  async remove(sessionId) {
    await call('delete', sessionPath(sessionId))
  }

  /** One session's controller store: restore, reading position, message writes and conversations (chat tabs). */
  scoped(sessionId) {
    let lastStreamingSave = 0
    return {
      restore: () => this.readSession(sessionId),
      position: (documentId, currentPage) => call('put', `${sessionPath(sessionId)}/position`, { data: { documentId, currentPage } }),
      messages: async (messages) => {
        if (!messages.length) return
        const streaming = messages.every(message => message.status === 'streaming')
        if (streaming && Date.now() - lastStreamingSave < STREAMING_SAVE_INTERVAL) return
        await call('put', `${sessionPath(sessionId)}/messages`, { data: { messages } })
        if (streaming) lastStreamingSave = Date.now()
      },
      createConversation: (id) => call('post', `${sessionPath(sessionId)}/conversations`, { data: { id } }),
      reorderConversations: (ids) => call('put', `${sessionPath(sessionId)}/conversations/order`, { data: { ids } }),
      /** 关闭对话：服务端一并删除它的问答与模型上下文。 */
      deleteConversation: (id) => call('delete', `${sessionPath(sessionId)}/conversations/${encodeURIComponent(id)}`),
      /**
       * 编辑已发送提问的文字、引用和截图，保留原页码，返回新分支 `{changed, requestId, branchPath, user, answer}`。
       */
      editQuestion: (conversationId, messageId, text, { quotes, attachments } = {}) => call(
        'post',
        `${sessionPath(sessionId)}/conversations/${encodeURIComponent(conversationId)}/questions/${encodeURIComponent(messageId)}/edit`,
        { data: { text, ...(quotes !== undefined ? { quotes } : {}), ...(attachments !== undefined ? { attachments } : {}) } },
      ),
      /** 在某个提问位置切换兄弟分支（只写选择、不调用模型）：服务端返回新的 `branchPath`。 */
      selectBranch: (conversationId, messageId, requestId) => call(
        'put',
        `${sessionPath(sessionId)}/conversations/${encodeURIComponent(conversationId)}/branch`,
        { data: { messageId, requestId } },
      ),
    }
  }
}
