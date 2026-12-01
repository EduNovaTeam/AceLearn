// 学习数据存储：会话、课件原件、消息与布局偏好都保存在本机服务端数据库（/api/learning/**）；
// 浏览器只保留打开中的会话。
import { apiCall } from '@/api/http.js'
import { t } from '@/i18n/Index.js'
import { CHAT_PANEL, EXPLANATION_PANEL, panelPreferences } from '../layout/panels.js'

const PANELS = { chatPanel: CHAT_PANEL, explanationPanel: EXPLANATION_PANEL }
/** 生成中的回答每 60ms 刷新一次界面；落库最多每秒一次，最终状态总是立即写入。 */
export const STREAMING_SAVE_INTERVAL = 1000
/** 课件最大 100 MB：上传与下载不套用默认的 30 秒请求超时。 */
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

  /** 课件原件。 */
  async readDocument(sessionId) {
    return call('get', `${sessionPath(sessionId)}/file`, { responseType: 'blob', ...FILE_TRANSFER })
  }

  async create(session, workspace, fileBlob) {
    const form = new FormData()
    form.append('session', JSON.stringify({
      id: session.id,
      title: session.title,
      documentId: workspace.documentId,
      fileName: workspace.fileName,
      fileType: workspace.fileType,
      totalPages: workspace.totalPages,
    }))
    form.append('file', fileBlob, workspace.fileName)
    return (await call('post', '/api/learning/sessions', { data: form, ...FILE_TRANSFER })).session
  }

  async rename(sessionId, title) {
    await call('patch', sessionPath(sessionId), { data: { title } })
  }

  async pin(sidebarPinned) {
    await call('put', '/api/learning/settings', { data: { sidebarPinned } })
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
      /** 关闭对话：服务端一并删除它的问答与模型上下文。 */
      deleteConversation: (id) => call('delete', `${sessionPath(sessionId)}/conversations/${encodeURIComponent(id)}`),
    }
  }
}
