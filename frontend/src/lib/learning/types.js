// Shared shapes (JSDoc, not runtime) and page validation for the learning workspace.
//
// @typedef {'pending'|'streaming'|'completed'|'stopped'|'error'} MessageStatus
// @typedef {'explain'|'question'} RequestKind
// @typedef {{ sessionId?: string, documentId: string, fileName: string, fileType: 'pdf'|'pptx'|'docx'|'md',
//   fileSize: number, totalPages: number, currentPage: number }} Workspace
// @typedef {{ id: string, title: string, customTitle: boolean, createdAt: number, updatedAt: number,
//   fileType: 'pdf'|'pptx'|'docx'|'md', used: boolean }} LearningSession
//   `used`：会话里已有任意消息（课件标签关闭前据此二次确认）；`fileType`：标签上按课件类型显示图标。
// @typedef {{ sidebarPinned: boolean, sidebarPosition: 'left'|'top', explanationPanel: import('../layout/panels.js').PanelPreferences|null,
//   chatPanel: import('../layout/panels.js').PanelPreferences|null }} AppSettings
//   `sidebarPosition`：'left' 为侧栏，'top' 为顶栏标签；`sidebarPinned` 为 false 时侧栏完全隐藏。
// @typedef {{ usedTokens: number, contextWindow: number, estimated: boolean }} ContextBudget
//   `usedTokens`：最后一次模型请求的输入+输出 token；`contextWindow`：该模型的上下文窗口；`estimated`：是否为估算值。
// @typedef {{ id: string, documentId: string, sequence: number, role: 'user'|'assistant', pageNumber: number,
//   kind: RequestKind, content: string, status: MessageStatus, requestId: string, error?: string,
//   reasoning?: string, tools?: ToolCall[], quotes?: import('./quotes.js').Quote[], attachments?: string[],
//   conversationId?: string, parentRequestId?: string|null, budget?: ContextBudget, localOnly?: boolean }} LearningMessage
//   `localOnly`：仅在视图中展示的未落库轮次，不参与分支、序号分配或模型上下文。
//   `attachments`：随提问发送的截图 id（/api/learning/sessions/:id/attachments/:attachmentId）。
//   `conversationId`：提问所在的对话（对话栏的标签页）；讲解属于整个会话，没有。
//   `parentRequestId`：同轮 user/assistant 相同的父提问轮（没有 = 分支根）。
//   `budget`：这轮回答的上下文占用（旧消息没有）。
//   `tools`：回答过程中模型的工具调用（思考过程里按时间显示；不发给模型）。
// @typedef {{ id: string, name: string, status: 'running'|'done'|'failed', after: number, query?: string,
//   pages?: { page: number, ok?: boolean }[], provider?: string, results?: { title: string, url: string, site?: string }[],
//   error?: string }} ToolCall
//   `after`：调用之前已有多少字的思考（思考过程按它把调用插回原位）；`pages` 是 read_pages 读的页与是否读到；
//   `results` 是 web_search 的结果（只留标题、链接、站点）。
// @typedef {{ pageNumber: number, text: string, image?: string }} PageMaterial
// @typedef {{ sessionId: string, conversationId: string, sessionTitle?: string, documentId: string, requestId: string,
//   pageNumber: number, totalPages: number, kind: RequestKind, input: string,
//   currentPage: PageMaterial, nearbyPages: PageMaterial[],
//   history: LearningMessage[], attachments?: string[],
//   getPageImage?: (pageNumber: number, signal: AbortSignal) => Promise<string|null> }} ChatRequest
//   `getPageImage` is live-turn-only: transport strips it from JSON and never stores returned screenshots.

export function validPage(value, totalPages) {
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null
  const page = Number(value)
  return Number.isSafeInteger(page) && page >= 1 && page <= totalPages ? page : null
}
