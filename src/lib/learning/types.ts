/** Shapes shared by the /api/chat request validator and prompt builder (the browser sends the same JSON). */
export type MessageStatus = 'pending' | 'streaming' | 'completed' | 'stopped' | 'error';
export type RequestKind = 'explain' | 'question';
export interface LearningMessage {
  id: string;
  documentId: string;
  sequence: number;
  role: 'user' | 'assistant';
  pageNumber: number;
  kind: RequestKind;
  content: string;
  status: MessageStatus;
  requestId: string;
  error?: string;
}
export interface PageMaterial {
  pageNumber: number;
  text: string;
  image?: string;
}
export interface ChatRequest {
  /** 客户端学习会话 id：模型上下文直接以它为主键落库，历史只在该会话首次出现时播种。 */
  sessionId: string;
  /**
   * 当前对话（对话栏的标签页）：提问的模型上下文只含本对话的问答与整个会话的讲解；
   * 讲解请求带打开着的对话，讲解本身仍属于整个会话。
   */
  conversationId: string;
  sessionTitle?: string;
  documentId: string;
  requestId: string;
  pageNumber: number;
  totalPages: number;
  kind: RequestKind;
  input: string;
  /** 当前页：文字与截图（Markdown 课件只有原文，没有截图）。 */
  currentPage: PageMaterial;
  /**
   * 当前页前后的页（不含当前页，最多各 20 页）：讲解固定前后 5 页，随轮下发；
   * 提问按「设置 → 对话」的课件上下文范围，进 read_pages 注册表（关闭工具调用时内联）。
   */
  nearbyPages: PageMaterial[];
  history: LearningMessage[];
  /** 随提问发送的截图 id（对话输入框的「截图」，张数上限见「设置 → 对话」，服务端按会话读取图片）；讲解不带。 */
  attachments?: string[];
  /** 本轮渲染器支持收到工具请求后才截图。 */
  supportsPageImages?: boolean;
}
