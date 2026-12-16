/**
 * 学习数据落库：会话、课件原件的位置、界面消息与侧栏/分栏偏好。
 *
 * - 会话 id、课件 documentId、消息 id 都由浏览器生成（crypto.randomUUID），服务端只校验格式。
 * - 每个会话恰好一份课件。桌面版只记课件在用户磁盘上的路径（sessions.file_path），不复制；没有路径时（浏览器开发
 *   模式、0.1.2 之前的会话）课件存在 <dataDir>/documents/<id>.<pdf|pptx|docx>。列表、搜索、打开会话都不读原件。
 *   路径上的文件不见了时打开会话照常，workspace.fileMissing 为 true，可以重新选择文件（relinkDocument）。
 * - last_used_at：创建、打开、改名、保存阅读位置或消息时刷新。
 * - 提问的界面消息按 id 引用随它发送的截图（见 attachments.ts），截图必须属于同一会话。
 * - 一个会话有一个或多个对话（对话栏的标签页，id 由浏览器生成；会话的第一个对话沿用会话 id）。提问的界面消息属于
 *   某个对话，讲解属于整个会话；关闭（删除）一个对话同时删除它的问答、模型上下文与仅由这个对话引用的截图。
 * - 删除会话同时删除数据目录里的课件副本、截图文件、对话、界面消息与模型上下文（外键级联）；用户磁盘上的课件不动。
 */
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative as relativePath, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { ImageMediaType } from '@/lib/images';
import { CHAT_LIMITS, CONTEXT_WINDOW_MAX_TOKENS } from '@/lib/settings';
import { attachmentPath, documentsDir, type Db } from '@/server/db';
import {
  descendantPath, hasRunningMessages, invalidateConversationCheckpoint, isPathPrefix, parseBranchPath,
  readBranchPath, requestAncestry, requestExists, writeBranchPath,
} from './branches';
import { isTranslationLanguage } from './languages';

export const DOCUMENT_MIME = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown; charset=utf-8',
} as const;
export type DocumentType = keyof typeof DOCUMENT_MIME;
export const DOCUMENT_MISSING = '找不到课件文件，它可能已被移动、改名或删除。';
const MAX_PAGES = 10_000;
const MAX_MESSAGE_LENGTH = 200_000;
const MAX_MESSAGE_SEQUENCE = 1_000_000;
export const MAX_MESSAGES_PER_WRITE = 200;

/** 请求内容不合法（400）。 */
export class LearningInputError extends Error {}
/** 会话不存在（404）。 */
export class LearningNotFoundError extends Error {}
/** 归属冲突：位置/消息不属于该会话、会话 id 已被占用（409）。 */
export class LearningConflictError extends Error {}

export const SESSION_MISSING = '会话不存在或已被删除。';

const Uuid = z.uuid().transform(value => value.toLowerCase());
const Page = z.number().int().min(1).max(MAX_PAGES);
/** 选区在整页 DOM 中的偏移与原始长度，独立于截取后的引用和消息正文长度。 */
const Offset = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** 会话名称：去掉首尾空白后 1～80 个字符（同前端改名校验）。 */
const SessionTitle = z.string().trim().refine(title => title.length > 0 && [...title].length <= 80);
const NewSession = z.object({
  id: Uuid, documentId: Uuid, title: SessionTitle, fileName: z.string().trim().min(1).max(255),
  fileType: z.enum(['pdf', 'pptx', 'docx', 'md']), totalPages: Page,
});
const Panel = z.object({ collapsed: z.boolean(), width: z.number().min(0).max(10_000).transform(Math.round) });
/** 「一键翻译」设置：展示原文（原件与译文两列对照）、源语言（auto = 自动识别）、目标语言（沿用 browser 存储值表示跟随系统）。 */
const Translation = z.object({
  showOriginal: z.boolean(),
  sourceLanguage: z.union([z.literal('auto'), z.string().refine(isTranslationLanguage)]),
  targetLanguage: z.union([z.literal('browser'), z.string().refine(isTranslationLanguage)]),
});
/** `lastSessionId`：上次停留的会话（null = 新建会话页），「启动时恢复上次的会话」用它。 */
const SettingsPatch = z.object({
  sidebarPinned: z.boolean().optional(), explanationPanel: Panel.optional(), chatPanel: Panel.optional(), translation: Translation.optional(),
  sidebarPosition: z.enum(['left', 'top']).optional(),
  lastSessionId: Uuid.nullable().optional(),
}).refine(patch => Object.values(patch).some(value => value !== undefined));
/**
 * `layer: 'translation'`：引用的是预览里的译文（开启「一键翻译」时选中的文字），不是课件原文。
 * `translationHash`：全文指纹使截取正文后的长译文仍能校验原选区，旧引用没有。
 * `kind: 'answer'`：引用的是对话栏里一条已完成的回答（messageId 指向它）。
 */
const Quote = z.object({
  id: z.string().max(64), text: z.string().max(600), kind: z.enum(['page', 'explanation', 'answer']), page: Page, start: Offset,
  length: Offset, messageId: Uuid.optional(), layer: z.literal('translation').optional(),
  translationHash: z.string().regex(/^[0-9a-f]{16}$/).optional(),
}).refine(quote => quote.translationHash === undefined || quote.layer === 'translation');
/** 随提问发送的截图 id（见 attachments.ts）。 */
const Attachments = z.array(Uuid).max(CHAT_LIMITS.screenshots.max);
/** 回答过程中的一次工具调用（前端 transport.js 的 toolRecord，边界同 TOOL_LIMITS）：只留展示所需，不含页面正文与摘要。 */
const ToolCall = z.object({
  id: z.string().min(1).max(100), name: z.string().min(1).max(64), status: z.enum(['running', 'done', 'failed']),
  after: z.number().int().min(0).max(200_000), query: z.string().max(200).optional(),
  pages: z.array(z.object({ page: Page, ok: z.boolean().optional() })).max(20).optional(),
  provider: z.string().max(32).optional(),
  results: z.array(z.object({ title: z.string().max(300), url: z.string().max(2_000), site: z.string().max(200).optional() })).max(10).optional(),
  error: z.string().max(500).optional(),
});
const ToolCalls = z.array(ToolCall).max(30);
/** 一轮回答的上下文占用：输入+输出的 token、模型上下文窗口、是否为估算值。 */
const Budget = z.object({
  usedTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  contextWindow: z.number().int().min(1).max(CONTEXT_WINDOW_MAX_TOKENS),
  estimated: z.boolean(),
});
/** 编辑提问：文字与发送时同一长度上限；省略的引用/截图沿用原问题，空数组表示移除全部。 */
const EditedQuestionText = z.string().trim().min(1).max(4000);
const EditedQuestionSelection = z.object({
  quotes: z.array(Quote).max(CHAT_LIMITS.quotes.max).optional(), attachments: Attachments.optional(),
});
/** 浏览器提交的一条界面消息（形状同前端 LearningMessage）。 */
const Message = z.object({
  id: Uuid, documentId: Uuid, sequence: z.number().int().min(0).max(MAX_MESSAGE_SEQUENCE), role: z.enum(['user', 'assistant']),
  pageNumber: Page, kind: z.enum(['explain', 'question']), content: z.string().max(MAX_MESSAGE_LENGTH),
  status: z.enum(['pending', 'streaming', 'completed', 'stopped', 'error']), requestId: Uuid,
  error: z.string().max(2_000).optional(), quotes: z.array(Quote).max(CHAT_LIMITS.quotes.max).optional(), attachments: Attachments.optional(),
  /** 提问所在的对话；讲解属于整个会话，不带。 */
  conversationId: Uuid.optional(),
  /** 同轮 user / assistant 相同的父请求（null = 分支根；不带 = 旧客户端，线性对话）。 */
  parentRequestId: Uuid.nullable().optional(),
  reasoning: z.string().max(200_000).optional(),
  tools: ToolCalls.optional(),
  /** 回答的上下文占用（回答过程中由前端写入）。 */
  budget: Budget.optional(),
});

export type PanelPreferences = z.output<typeof Panel>;
export type TranslationSettings = z.output<typeof Translation>;
export type QuoteView = z.output<typeof Quote>;
export type MessageView = z.output<typeof Message>;
export type NewSessionInput = z.output<typeof NewSession>;
export interface SessionView {
  id: string; title: string; customTitle: boolean; createdAt: number; updatedAt: number; fileType: DocumentType; used: boolean;
}
/** `branchPath`：当前选中的分支（根到叶的 requestId）；没有分支树（旧库/旧客户端）时不带。 */
export interface ConversationView { id: string; createdAt: number; branchPath?: string[] }
/** `filePath`：课件在用户磁盘上的位置（null = 数据目录里的副本）；`fileMissing`：打开时找不到课件文件。 */
export interface WorkspaceView {
  sessionId: string; documentId: string; fileName: string; fileType: DocumentType; fileSize: number;
  totalPages: number; currentPage: number; filePath: string | null; fileMissing: boolean;
}
export interface LearningSettings {
  sidebarPinned: boolean; sidebarPosition: 'left' | 'top'; explanationPanel: PanelPreferences | null; chatPanel: PanelPreferences | null;
  translation: TranslationSettings | null; lastSessionId: string | null;
}
export interface SessionSearchRow {
  id: string; title: string; fileName: string; fileType: DocumentType; updatedAt: number; messageCount: number;
  matchKind: 'title' | 'file' | 'message'; snippet: string;
}

export const CONVERSATION_MISSING = '对话不存在或已被关闭。';

/** 校验失败统一报 400 文案。 */
export function parse<T extends z.ZodType>(schema: T, value: unknown, message: string): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new LearningInputError(message);
  return parsed.data;
}

export function isUuid(value: unknown): value is string {
  return Uuid.safeParse(value).success;
}

export function sessionTitle(value: unknown): string {
  return parse(SessionTitle, value, '会话名称需为 1～80 个字符。');
}

/** 检查文件开头这么多字节是否与声明的类型一致。 */
const HEAD_BYTES = 4096;

/** 上传的原件与声明的类型一致：PDF 以 %PDF- 开头，PPTX / DOCX 是 ZIP 包，Markdown 是文本（开头没有 NUL 字节）。 */
export function matchesDocumentType(content: Uint8Array, type: DocumentType): boolean {
  if (type === 'pdf') return content.length >= 5 && Buffer.from(content.subarray(0, 5)).toString('latin1') === '%PDF-';
  if (type === 'md') return !content.subarray(0, HEAD_BYTES).includes(0);
  return content.length >= 4 && content[0] === 0x50 && content[1] === 0x4b && content[2] === 0x03 && content[3] === 0x04;
}

/** 新会话的元数据（课件原件另行校验）；名称不合法时报名称文案。 */
export function newSessionInput(value: unknown): NewSessionInput {
  const parsed = NewSession.safeParse(value);
  if (parsed.success) return parsed.data;
  if (parsed.error.issues.some(issue => issue.path[0] === 'title')) sessionTitle(undefined);
  throw new LearningInputError('会话信息无效。');
}

export function documentPath(dataDir: string, sessionId: string, fileType: DocumentType): string {
  return join(documentsDir(dataDir), `${sessionId}.${fileType}`);
}

/** 课件来源：桌面版给出用户磁盘上的路径（只记录，不复制）；浏览器里没有路径，上传的内容存一份到数据目录。 */
export type DocumentSource = { path: string } | { content: Uint8Array };

/** 用户给出的课件路径：绝对路径、是普通文件、开头与声明的类型一致。返回文件大小。 */
export function checkDocumentPath(path: unknown, type: DocumentType): { path: string; size: number } {
  if (typeof path !== 'string' || !path || !isAbsolute(path)) throw new LearningInputError('课件路径无效。');
  let size: number;
  let head = new Uint8Array(HEAD_BYTES);
  try {
    const stats = statSync(path);
    if (!stats.isFile()) throw new Error('not a file');
    size = stats.size;
    const fd = openSync(path, 'r');
    try { head = head.subarray(0, readSync(fd, head, 0, head.length, 0)); } finally { closeSync(fd); }
  } catch {
    throw new LearningInputError(DOCUMENT_MISSING);
  }
  if (size === 0) throw new LearningInputError('课件文件为空。');
  if (!matchesDocumentType(head, type)) throw new LearningInputError('课件内容与文件类型不符。');
  return { path, size };
}

function checkDocumentContent(content: Uint8Array, type: DocumentType): number {
  if (content.length === 0) throw new LearningInputError('课件文件为空。');
  if (!matchesDocumentType(content, type)) throw new LearningInputError('课件内容与文件类型不符。');
  return content.length;
}

/** 仅在即将替换或删除已有副本时检查：重选或另一个会话可能通过符号链接选中了这份文件。 */
function linkedCopy(db: Db, target: string): boolean {
  const links = db.all<{ file_path: string }>('SELECT DISTINCT file_path FROM sessions WHERE file_path IS NOT NULL');
  if (!links.length) return false;
  const copy = realpathSync.native(target);
  return links.some(({ file_path: path }) => {
    if (path === target) return true;
    try { return relativePath(copy, realpathSync.native(path)) === ''; }
    catch { return false; } // 其他会话的路径可能已经失效。
  });
}

/** 先在事务外写新副本。提交前保留旧副本，写库、改名或提交失败时恢复原来的文件状态。 */
function writeDocument(
  db: Db, dataDir: string, sessionId: string, fileType: DocumentType, content: Uint8Array, save: () => void,
): void {
  mkdirSync(documentsDir(dataDir), { recursive: true });
  const target = documentPath(dataDir, sessionId, fileType);
  const replacing = isFile(target);
  if (replacing && (!db.get('SELECT 1 FROM sessions WHERE id = ? AND file_path IS NULL', [sessionId]) || linkedCopy(db, target))) {
    throw new LearningConflictError('课件路径无效。');
  }
  const temporary = `${target}.tmp-${randomUUID()}`;
  const backup = `${temporary}.old`;
  let backedUp = false, installed = false;
  try {
    writeFileSync(temporary, content, { mode: 0o600 });
    db.transaction(() => {
      save();
      if (replacing) {
        renameSync(target, backup);
        backedUp = true;
      }
      renameSync(temporary, target);
      installed = true;
    });
  } catch (cause) {
    rmSync(installed ? target : temporary, { force: true });
    if (backedUp) renameSync(backup, target);
    throw cause;
  }
  if (backedUp) rmSync(backup, { force: true });
}

function removeDocument(db: Db, dataDir: string, sessionId: string, fileType: DocumentType): void {
  const target = documentPath(dataDir, sessionId, fileType);
  if (isFile(target) && !linkedCopy(db, target)) rmSync(target, { force: true });
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

function storedJson<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

interface SessionRow {
  id: string; title: string; custom_title: number; created_at: number; updated_at: number; file_type: DocumentType; used?: number;
}
interface WorkspaceRow extends SessionRow {
  document_id: string; file_name: string; file_type: DocumentType; file_size: number; file_path: string | null;
  total_pages: number; current_page: number;
}

function sessionView(row: SessionRow): SessionView {
  return {
    id: String(row.id), title: String(row.title), customTitle: Number(row.custom_title) === 1,
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    fileType: row.file_type, used: Boolean(row.used),
  };
}

function messageView(row: Record<string, unknown>, documentId: string): MessageView {
  let quotes: QuoteView[] | undefined;
  if (typeof row['quotes_json'] === 'string' && row['quotes_json']) {
    try {
      const parsed = z.array(Quote).safeParse(JSON.parse(row['quotes_json']));
      quotes = parsed.success ? parsed.data : undefined;
    } catch { quotes = undefined; }
  }
  const attachments = storedJson(Attachments, row['attachments_json']);
  const tools = storedJson(ToolCalls, row['tools_json']);
  const budget = storedJson(Budget, row['budget_json']);
  return {
    id: String(row['id']), documentId, sequence: Number(row['sequence']), role: row['role'] as MessageView['role'],
    pageNumber: Number(row['page_number']), kind: row['kind'] as MessageView['kind'], content: String(row['content']),
    status: row['status'] as MessageView['status'], requestId: String(row['request_id']),
    ...(typeof row['parent_request_id'] === 'string' && row['parent_request_id'] ? { parentRequestId: row['parent_request_id'] } : {}),
    ...(typeof row['error'] === 'string' && row['error'] ? { error: row['error'] } : {}),
    ...(quotes?.length ? { quotes } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(typeof row['conversation_id'] === 'string' ? { conversationId: row['conversation_id'] } : {}),
    ...(typeof row['reasoning'] === 'string' && row['reasoning'] ? { reasoning: row['reasoning'] } : {}),
    ...(tools?.length ? { tools } : {}),
    ...(budget ? { budget } : {}),
  };
}

const SESSION_COLUMNS = 'id, title, custom_title, created_at, updated_at, file_type';
const MESSAGE_COLUMNS = `id, conversation_id, sequence, role, page_number, kind, content, quotes_json, attachments_json, reasoning,
  tools_json, status, error, request_id, parent_request_id, budget_json`;

/** 一个会话的对话，从左到右；带有分支树的对话带上当前选中的分支。 */
export function listConversations(db: Db, sessionId: string): ConversationView[] {
  return db.all<{ id: string; created_at: number; branch_path_json: string | null }>(
    'SELECT id, created_at, branch_path_json FROM conversations WHERE session_id = ? ORDER BY position ASC, id ASC', [sessionId],
  ).map((row) => {
    const branchPath = parseBranchPath(row.branch_path_json);
    return {
      id: String(row.id), createdAt: Number(row.created_at),
      ...(branchPath && branchPath.length ? { branchPath } : {}),
    };
  });
}

/** 课件标签保持创建或手动排序的顺序，不随回答更新而跳动。 */
export function listSessions(db: Db): SessionView[] {
  return db.all<SessionRow>(
    `SELECT ${SESSION_COLUMNS}, EXISTS(SELECT 1 FROM messages WHERE session_id = sessions.id) AS used
     FROM sessions ORDER BY position ASC, id ASC`,
  ).map(sessionView);
}

/** 全量标签顺序必须与事务内的现存集合一致；过期的拖动不能覆盖随后新开或关闭的标签。 */
function tabOrder(input: unknown, current: { id: string }[], conflict: string): string[] {
  const ids = parse(z.array(Uuid), input, '标签顺序无效。');
  const selected = new Set(ids);
  if (selected.size !== ids.length) throw new LearningInputError('标签顺序无效。');
  if (current.length !== ids.length || current.some(row => !selected.has(row.id))) {
    throw new LearningConflictError(conflict);
  }
  return ids;
}

export function reorderSessions(db: Db, input: unknown): SessionView[] {
  return db.transaction(() => {
    const ids = tabOrder(input, db.all<{ id: string }>('SELECT id FROM sessions'), '会话列表已变化，请重新排序。');
    ids.forEach((id, position) => { db.run('UPDATE sessions SET position = ? WHERE id = ?', [position, id]); });
    return listSessions(db);
  });
}

export function reorderConversations(db: Db, sessionId: string, input: unknown): void {
  db.transaction(() => {
    lockSession(db, sessionId);
    const rows = db.all<{ id: string; position: number }>('SELECT id, position FROM conversations WHERE session_id = ?', [sessionId]);
    const ids = tabOrder(input, rows, '对话列表已变化，请重新排序。');
    const positions = new Map(rows.map(row => [row.id, row.position]));
    ids.forEach((id, position) => {
      if (positions.get(id) !== position) {
        db.run('UPDATE conversations SET position = ? WHERE session_id = ? AND id = ?', [position, sessionId, id]);
      }
    });
  });
}

/** 启动时：上次没走完的生成（页面关闭、断网）不会再有人写回，标成「已停止」。 */
export function stopUnfinishedMessages(db: Db, now = Date.now()): number {
  const changes = db.run("UPDATE messages SET status = 'stopped', updated_at = ? WHERE status IN ('pending', 'streaming')", [now]).changes;
  db.run("UPDATE chat_messages SET status = 'stopped' WHERE status IN ('pending', 'streaming')");
  return changes;
}

export function readSettings(db: Db): LearningSettings {
  const row = db.get<{
    sidebar_pinned: number; sidebar_position: 'left' | 'top'; explanation_panel_json: string | null; chat_panel_json: string | null; translation_json: string | null;
    last_session_id: string | null;
  }>(
    `SELECT sidebar_pinned, sidebar_position, explanation_panel_json, chat_panel_json, translation_json, last_session_id
     FROM learning_settings WHERE id = 1`,
  );
  return {
    sidebarPinned: row ? Number(row.sidebar_pinned) !== 0 : true,
    sidebarPosition: row?.sidebar_position ?? 'left',
    explanationPanel: storedJson(Panel, row?.explanation_panel_json),
    chatPanel: storedJson(Panel, row?.chat_panel_json),
    translation: storedJson(Translation, row?.translation_json),
    lastSessionId: typeof row?.last_session_id === 'string' ? row.last_session_id : null,
  };
}

/** 部分更新：只改请求里出现的键。 */
export function saveSettings(db: Db, patch: unknown, now = Date.now()): LearningSettings {
  const updates = parse(SettingsPatch, patch, '布局偏好无效。');
  return db.transaction(() => {
    db.run('INSERT INTO learning_settings (id, sidebar_pinned, updated_at) VALUES (1, 1, ?) ON CONFLICT (id) DO NOTHING', [now]);
    const next = { ...readSettings(db), ...updates };
    db.run(
      `UPDATE learning_settings SET sidebar_pinned = ?, sidebar_position = ?, explanation_panel_json = ?, chat_panel_json = ?, translation_json = ?,
         last_session_id = ?, updated_at = ? WHERE id = 1`,
      [next.sidebarPinned, next.sidebarPosition, next.explanationPanel ? JSON.stringify(next.explanationPanel) : null,
        next.chatPanel ? JSON.stringify(next.chatPanel) : null, next.translation ? JSON.stringify(next.translation) : null,
        next.lastSessionId ?? null, now],
    );
    return next;
  });
}

/**
 * 建会话：路径来源只记录位置；内容来源保存副本。元数据与第一个对话（id 沿用会话 id）在同一事务中写入。
 * 同一个文件可以建多个会话。
 */
export function createSession(db: Db, dataDir: string, input: NewSessionInput, source: DocumentSource, now = Date.now()): SessionView {
  const file = 'path' in source ? checkDocumentPath(source.path, input.fileType)
    : { path: null, size: checkDocumentContent(source.content, input.fileType) };
  if (db.get('SELECT 1 FROM sessions WHERE id = ? OR document_id = ?', [input.id, input.documentId])) {
    throw new LearningConflictError('会话已存在。');
  }
  const save = () => {
    db.run(
      `INSERT INTO sessions (id, title, custom_title, document_id, file_name, file_type, file_size, file_path, total_pages,
         current_page, position, created_at, updated_at, last_used_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, 1, (SELECT COALESCE(MAX(position), -1) + 1 FROM sessions), ?, ?, ?)`,
      [input.id, input.title, input.documentId, input.fileName, input.fileType, file.size, file.path, input.totalPages, now, now, now],
    );
    db.run('INSERT INTO conversations (id, session_id, position, created_at) VALUES (?, ?, 0, ?)', [input.id, input.id, now]);
  };
  try {
    if ('path' in source) db.transaction(save);
    else writeDocument(db, dataDir, input.id, input.fileType, source.content, save);
  } catch (cause) {
    if (cause instanceof Error && /UNIQUE|constraint/i.test(cause.message)) throw new LearningConflictError('会话已存在。');
    throw cause;
  }
  return { id: input.id, title: input.title, customTitle: false, createdAt: now, updatedAt: now, fileType: input.fileType, used: false };
}

/** 课件文件在哪：用户磁盘上的路径，或数据目录里的副本。 */
function documentLocation(dataDir: string, sessionId: string, row: { file_type: DocumentType; file_path: string | null }): string {
  return row.file_path ?? documentPath(dataDir, sessionId, row.file_type);
}

/** 打开会话：会话、课件信息（不含原件，标出课件文件是否还在）、对话与全部界面消息；同时刷新 last_used_at。 */
export function openSession(db: Db, dataDir: string, sessionId: string, now = Date.now()): {
  session: SessionView; workspace: WorkspaceView; conversations: ConversationView[]; messages: MessageView[];
} | null {
  if (!isUuid(sessionId)) return null;
  return db.transaction(() => {
    const row = db.get<WorkspaceRow>(
      `UPDATE sessions SET last_used_at = ? WHERE id = ?
       RETURNING ${SESSION_COLUMNS}, document_id, file_name, file_size, file_path, total_pages, current_page`,
      [now, sessionId],
    );
    if (!row) return null;
    const documentId = String(row.document_id);
    const messages = db.all(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE session_id = ? ORDER BY sequence ASC, id ASC`,
      [sessionId],
    );
    return {
      session: sessionView({ ...row, used: messages.length }),
      workspace: {
        sessionId: String(row.id), documentId, fileName: String(row.file_name), fileType: row.file_type,
        fileSize: Number(row.file_size), totalPages: Number(row.total_pages), currentPage: Number(row.current_page),
        filePath: row.file_path ?? null, fileMissing: !isFile(documentLocation(dataDir, sessionId, row)),
      },
      conversations: listConversations(db, sessionId),
      messages: messages.map(message => messageView(message, documentId)),
    };
  });
}

/** 课件原件在磁盘上的位置与大小（打开会话时按流读取，不整份读进内存）；会话不存在为 null，课件文件找不到为 'missing'。 */
export function documentFile(db: Db, dataDir: string, sessionId: string): { path: string; size: number; fileType: DocumentType } | 'missing' | null {
  if (!isUuid(sessionId)) return null;
  const row = db.get<{ file_type: DocumentType; file_path: string | null }>('SELECT file_type, file_path FROM sessions WHERE id = ?', [sessionId]);
  if (!row) return null;
  const path = documentLocation(dataDir, sessionId, row);
  try {
    const stats = statSync(path);
    return stats.isFile() ? { path, size: stats.size, fileType: row.file_type } : 'missing';
  } catch {
    return 'missing';
  }
}

const ASSET_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.m4a': 'audio/mp4',
  '.flac': 'audio/flac', '.aac': 'audio/aac', '.opus': 'audio/ogg',
};

/**
 * Markdown 课件里相对路径的图片、音频与视频：相对课件文件所在目录，只提供这些媒体类型。会话没有磁盘路径（浏览器上传的
 * 副本）、不是 Markdown、或文件不存在时为 null。
 */
export function markdownAsset(db: Db, sessionId: string, src: unknown): { path: string; size: number; mediaType: string } | null {
  if (!isUuid(sessionId) || typeof src !== 'string' || !src) return null;
  const row = db.get<{ file_type: DocumentType; file_path: string | null }>('SELECT file_type, file_path FROM sessions WHERE id = ?', [sessionId]);
  if (row?.file_type !== 'md' || !row.file_path) return null;
  const relative = src.replace(/[?#].*$/, '');
  let decoded = relative;
  try { decoded = decodeURIComponent(relative); } catch { decoded = relative; }
  for (const candidate of new Set([relative, decoded])) {
    try {
      const root = realpathSync(dirname(row.file_path));
      const path = realpathSync(resolve(root, candidate));
      const within = relativePath(root, path);
      if (within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) continue;
      const mediaType = ASSET_TYPES[extname(path).toLowerCase()];
      if (!mediaType) continue;
      const stats = statSync(path);
      if (stats.isFile()) return { path, size: stats.size, mediaType };
    } catch { /* try the next spelling */ }
  }
  return null;
}

/**
 * 重新选择课件文件（找不到原来的文件时）：必须与会话的课件类型相同。改为记录新路径（或存新的副本）；
 * 原来在数据目录里的副本随之删除。
 */
export function relinkDocument(db: Db, dataDir: string, sessionId: string, source: DocumentSource, now = Date.now()): void {
  const row = isUuid(sessionId)
    ? db.get<{ file_type: DocumentType; file_path: string | null }>('SELECT file_type, file_path FROM sessions WHERE id = ?', [sessionId])
    : undefined;
  if (!row) throw new LearningNotFoundError(SESSION_MISSING);
  if ('path' in source) {
    const linked = checkDocumentPath(source.path, row.file_type);
    db.run('UPDATE sessions SET file_path = ?, file_size = ?, last_used_at = ? WHERE id = ?', [linked.path, linked.size, now, sessionId]);
    if (row.file_path === null) removeDocument(db, dataDir, sessionId, row.file_type);
    return;
  }
  const size = checkDocumentContent(source.content, row.file_type);
  writeDocument(db, dataDir, sessionId, row.file_type, source.content, () => {
    db.run('UPDATE sessions SET file_path = NULL, file_size = ?, last_used_at = ? WHERE id = ?', [size, now, sessionId]);
  });
}

/** 课件页数变了（文件被修改、重新选择了文件）：按新页数更新，阅读位置收到范围内；超出的页上的讲解与问答保留。 */
export function setTotalPages(db: Db, sessionId: string, value: unknown): number {
  const totalPages = parse(Page, value, '课件页数无效。');
  const row = isUuid(sessionId)
    ? db.get<{ total_pages: number }>(
      'UPDATE sessions SET total_pages = ?, current_page = MIN(current_page, ?) WHERE id = ? RETURNING total_pages',
      [totalPages, totalPages, sessionId],
    )
    : undefined;
  if (!row) throw new LearningNotFoundError(SESSION_MISSING);
  return Number(row.total_pages);
}

export function renameSession(db: Db, sessionId: string, title: string, now = Date.now()): SessionView {
  const row = isUuid(sessionId)
    ? db.get<SessionRow>(
      `UPDATE sessions SET title = ?, custom_title = 1, updated_at = ?, last_used_at = ?
       WHERE id = ? RETURNING ${SESSION_COLUMNS}`,
      [title, now, now, sessionId],
    )
    : undefined;
  if (!row) throw new LearningNotFoundError('会话不存在。');
  return sessionView(row);
}

function lockSession(db: Db, sessionId: string): { documentId: string; totalPages: number } {
  const row = isUuid(sessionId)
    ? db.get<{ document_id: string; total_pages: number }>('SELECT document_id, total_pages FROM sessions WHERE id = ?', [sessionId])
    : undefined;
  if (!row) throw new LearningNotFoundError(SESSION_MISSING);
  return { documentId: String(row.document_id), totalPages: Number(row.total_pages) };
}

/** 阅读位置（聚焦页）；不改变列表排序。 */
export function savePosition(db: Db, sessionId: string, documentId: unknown, page: unknown, now = Date.now()): void {
  db.transaction(() => {
    const session = lockSession(db, sessionId);
    if (typeof documentId !== 'string' || documentId.toLowerCase() !== session.documentId) {
      throw new LearningConflictError('阅读位置不属于当前会话。');
    }
    const currentPage = parse(Page, page, '页码无效。');
    if (currentPage > session.totalPages) throw new LearningInputError('页码无效。');
    db.run('UPDATE sessions SET current_page = ?, last_used_at = ? WHERE id = ?', [currentPage, now, sessionId]);
  });
}

/**
 * 写入/覆盖一批界面消息；消息一经写入就固定归属于该会话与对话，引用的截图也必须属于该会话。
 * 提问必须属于本会话的某个对话，讲解不属于任何对话。
 */
export function saveMessages(db: Db, sessionId: string, values: unknown, now = Date.now()): number {
  const messages = parse(z.array(Message).max(MAX_MESSAGES_PER_WRITE), values, '消息内容无效。');
  return db.transaction(() => {
    const session = lockSession(db, sessionId);
    /** 本批新写入的提问轮（user 行原本不存在）：只有它们可以推进当前分支。 */
    const freshTurns = new Map<string, { conversationId: string; requestId: string; parent: string | null | undefined }>();
    for (const message of messages) {
      if (message.documentId !== session.documentId) throw new LearningConflictError('消息不属于当前会话。');
      if (message.pageNumber > session.totalPages) throw new LearningInputError('页码无效。');
      const attachments = message.attachments ?? [];
      if (attachments.length && (message.role !== 'user' || message.kind !== 'question')) throw new LearningInputError('消息内容无效。');
      const conversationId = message.conversationId ?? null;
      if ((message.kind === 'question') !== (conversationId !== null)) throw new LearningInputError('消息内容无效。');
      if (conversationId && !db.get('SELECT 1 FROM conversations WHERE id = ? AND session_id = ?', [conversationId, sessionId])) {
        throw new LearningConflictError(CONVERSATION_MISSING);
      }
      for (const id of attachments) {
        if (!db.get('SELECT 1 FROM attachments WHERE id = ? AND session_id = ?', [id, sessionId])) {
          throw new LearningConflictError('截图不属于当前会话。');
        }
      }
      const fresh = !db.get('SELECT 1 FROM messages WHERE id = ?', [message.id]);
      const parentRequestId = message.parentRequestId === undefined ? null : message.parentRequestId;
      const { changes } = db.run(
        `INSERT INTO messages (id, session_id, conversation_id, sequence, role, page_number, kind, content, quotes_json,
           attachments_json, reasoning, tools_json, status, error, request_id, parent_request_id, budget_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET sequence = excluded.sequence, role = excluded.role, page_number = excluded.page_number,
           kind = excluded.kind, content = excluded.content, quotes_json = excluded.quotes_json,
           attachments_json = excluded.attachments_json, reasoning = excluded.reasoning, tools_json = excluded.tools_json,
           status = excluded.status, error = excluded.error, request_id = excluded.request_id,
           parent_request_id = coalesce(excluded.parent_request_id, messages.parent_request_id),
           budget_json = coalesce(excluded.budget_json, messages.budget_json), updated_at = excluded.updated_at
         WHERE messages.session_id = excluded.session_id AND messages.conversation_id IS excluded.conversation_id`,
        [message.id, sessionId, conversationId, message.sequence, message.role, message.pageNumber, message.kind, message.content,
          message.quotes?.length ? JSON.stringify(message.quotes) : null, attachments.length ? JSON.stringify(attachments) : null,
          message.reasoning || null, message.tools?.length ? JSON.stringify(message.tools) : null, message.status,
          message.error || null, message.requestId, parentRequestId, message.budget ? JSON.stringify(message.budget) : null, now],
      );
      if (!changes) throw new LearningConflictError('消息归属不可修改。');
      if (fresh && message.kind === 'question' && message.role === 'user' && conversationId) {
        freshTurns.set(`${conversationId}:${message.requestId}`, {
          conversationId, requestId: message.requestId, parent: message.parentRequestId,
        });
      }
    }
    for (const turn of freshTurns.values()) {
      const current = readBranchPath(db, turn.conversationId);
      if (current?.includes(turn.requestId)) continue;
      // 旧客户端不带父节点：对话已有分支树时追加到当前叶；没有分支树时保持线性（不改路径）。
      let parent = turn.parent;
      if (parent === undefined) parent = current && current.length ? current[current.length - 1] : undefined;
      if (parent === undefined) {
        // Linear conversations still need ancestry before their first edit; do not enable branch filtering yet.
        const previous = db.get<{ request_id: string }>(
          `SELECT request_id FROM messages WHERE conversation_id = ? AND kind = 'question' AND role = 'user'
           AND sequence < (SELECT min(sequence) FROM messages WHERE conversation_id = ? AND request_id = ?)
           ORDER BY sequence DESC, id DESC LIMIT 1`, [turn.conversationId, turn.conversationId, turn.requestId]);
        if (previous) db.run('UPDATE messages SET parent_request_id = ? WHERE conversation_id = ? AND request_id = ?',
          [previous.request_id, turn.conversationId, turn.requestId]);
        continue;
      }
      if (parent === turn.requestId || (parent !== null && !requestExists(db, turn.conversationId, parent))) {
        throw new LearningConflictError('消息内容无效。');
      }
      const next = parent === null
        ? [turn.requestId]
        : [...requestAncestry(db, turn.conversationId, parent), turn.requestId];
      if (parent !== null) {
        db.run(
          `UPDATE messages SET parent_request_id = ? WHERE conversation_id = ? AND request_id = ? AND parent_request_id IS NULL`,
          [parent, turn.conversationId, turn.requestId],
        );
      }
      writeBranchPath(db, turn.conversationId, next);
      if (current && current.length && !isPathPrefix(current, next)) {
        invalidateConversationCheckpoint(db, turn.conversationId, now);
      }
    }
    if (messages.length) db.run('UPDATE sessions SET updated_at = ?, last_used_at = ? WHERE id = ?', [now, now, sessionId]);
    return messages.length;
  });
}

export interface EditedQuestion {
  changed: boolean; requestId?: string; branchPath: string[]; user?: MessageView; answer?: MessageView;
}

/**
 * 编辑已发送提问的文字、引用和截图，沿用原父节点与页码并创建新分支；旧轮及后续完整保留。
 * 只有文字、引用与截图都没变时不建分支；无效内容或截图归属错误不产生任何写入。
 */
export function editQuestion(
  db: Db, sessionId: string, conversationId: string, messageId: string, value: unknown, selection: unknown = {}, now = Date.now(),
): EditedQuestion {
  if (!isUuid(conversationId) || !isUuid(messageId)) throw new LearningInputError('消息内容无效。');
  const text = parse(EditedQuestionText, value, '消息内容无效。');
  const selected = parse(EditedQuestionSelection, selection, '消息内容无效。');
  return db.transaction(() => {
    const session = lockSession(db, sessionId);
    if (!db.get('SELECT 1 FROM conversations WHERE id = ? AND session_id = ?', [conversationId, sessionId])) {
      throw new LearningNotFoundError(CONVERSATION_MISSING);
    }
    const original = db.get<{
      conversation_id: string | null; role: string; kind: string; page_number: number; content: string;
      quotes_json: string | null; attachments_json: string | null; request_id: string; parent_request_id: string | null;
      sequence: number;
    }>(
      `SELECT conversation_id, role, kind, page_number, content, quotes_json, attachments_json, request_id,
         parent_request_id, sequence
       FROM messages WHERE id = ? AND session_id = ?`,
      [messageId, sessionId],
    );
    if (!original || original.conversation_id !== conversationId || original.role !== 'user' || original.kind !== 'question') {
      throw new LearningInputError('消息内容无效。');
    }
    if (original.page_number > session.totalPages) throw new LearningInputError('页码无效。');
    const currentPath = readBranchPath(db, conversationId) ?? [];
    const originalQuotes = storedJson(z.array(Quote), original.quotes_json) ?? [];
    const originalAttachments = storedJson(Attachments, original.attachments_json) ?? [];
    const quotes = selected.quotes ?? originalQuotes;
    const attachments = selected.attachments ?? originalAttachments;
    if (quotes.some(quote => quote.page > session.totalPages)) throw new LearningInputError('页码无效。');
    for (const id of attachments) {
      if (!db.get('SELECT 1 FROM attachments WHERE id = ? AND session_id = ?', [id, sessionId])) {
        throw new LearningConflictError('截图不属于当前会话。');
      }
    }
    if (text === String(original.content).trim() && JSON.stringify(quotes) === JSON.stringify(originalQuotes)
      && JSON.stringify(attachments) === JSON.stringify(originalAttachments)) return { changed: false, branchPath: currentPath };

    if (hasRunningMessages(db, conversationId)) {
      throw new LearningConflictError('回答正在生成，请先停止回答再切换分支。');
    }
    let parent = original.parent_request_id;
    if (parent && !requestExists(db, conversationId, parent)) parent = null;
    const requestId = randomUUID();
    const userId = randomUUID();
    const answerId = randomUUID();
    // Creation order is stable across reloads; the selected ancestry, not numeric sequence, chooses the visible branch.
    const userSequence = Number(db.get<{ last: number }>('SELECT coalesce(max(sequence), -1) AS last FROM messages WHERE session_id = ?', [sessionId])?.last ?? -1) + 1;
    const answerSequence = userSequence + 1;
    if (answerSequence > MAX_MESSAGE_SEQUENCE) throw new LearningInputError('消息内容无效。');
    db.run(
      `INSERT INTO messages (id, session_id, conversation_id, sequence, role, page_number, kind, content, quotes_json,
         attachments_json, reasoning, tools_json, status, error, request_id, parent_request_id, budget_json, updated_at)
       VALUES (?, ?, ?, ?, 'user', ?, 'question', ?, ?, ?, NULL, NULL, 'completed', NULL, ?, ?, NULL, ?)`,
      [userId, sessionId, conversationId, userSequence, original.page_number, text,
        quotes.length ? JSON.stringify(quotes) : null, attachments.length ? JSON.stringify(attachments) : null, requestId, parent, now],
    );
    db.run(
      `INSERT INTO messages (id, session_id, conversation_id, sequence, role, page_number, kind, content, quotes_json,
         attachments_json, reasoning, tools_json, status, error, request_id, parent_request_id, budget_json, updated_at)
       VALUES (?, ?, ?, ?, 'assistant', ?, 'question', '', NULL, NULL, NULL, NULL, 'pending', NULL, ?, ?, NULL, ?)`,
      [answerId, sessionId, conversationId, answerSequence, original.page_number, requestId, parent, now],
    );
    const branchPath = parent
      ? [...requestAncestry(db, conversationId, parent), requestId]
      : [requestId];
    writeBranchPath(db, conversationId, branchPath);
    invalidateConversationCheckpoint(db, conversationId, now);
    db.run('UPDATE sessions SET updated_at = ?, last_used_at = ? WHERE id = ?', [now, now, sessionId]);
    const rows = db.all<Record<string, unknown>>(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id IN (?, ?) ORDER BY sequence ASC, id ASC`, [userId, answerId],
    );
    const [userRow, answerRow] = rows;
    return {
      changed: true, requestId, branchPath,
      user: messageView(userRow, session.documentId),
      answer: messageView(answerRow, session.documentId),
    };
  });
}

/**
 * 在某个提问位置切换到兄弟分支：targetRequestId 必须与 messageId 那条提问同父；写入当前分支路径
 * （恢复 target 最近更新的后代），使本对话检查点失效（版本递增，旧摘要不会串到新分支）。
 * 不调用模型；有回答正在生成时拒绝，等它停止后再切换。
 */
export function selectBranch(
  db: Db, sessionId: string, conversationId: string, messageId: unknown, targetRequestId: unknown, now = Date.now(),
): string[] {
  const message = parse(Uuid, messageId, '消息内容无效。');
  const target = parse(Uuid, targetRequestId, '消息内容无效。');
  return db.transaction(() => {
    lockSession(db, sessionId);
    if (!db.get('SELECT 1 FROM conversations WHERE id = ? AND session_id = ?', [conversationId, sessionId])) {
      throw new LearningNotFoundError(CONVERSATION_MISSING);
    }
    const row = db.get<{ request_id: string; parent_request_id: string | null }>(
      `SELECT request_id, parent_request_id FROM messages
       WHERE id = ? AND session_id = ? AND conversation_id = ? AND role = 'user' AND kind = 'question'`,
      [message, sessionId, conversationId],
    );
    if (!row) throw new LearningInputError('消息内容无效。');
    const targetRow = db.get<{ parent_request_id: string | null }>(
      `SELECT parent_request_id FROM messages
       WHERE conversation_id = ? AND request_id = ? AND kind = 'question' ORDER BY sequence ASC, id ASC LIMIT 1`,
      [conversationId, target],
    );
    if (!targetRow || (targetRow.parent_request_id ?? null) !== (row.parent_request_id ?? null)) {
      throw new LearningInputError('消息内容无效。');
    }
    if (hasRunningMessages(db, conversationId)) {
      throw new LearningConflictError('回答正在生成，请先停止回答再切换分支。');
    }
    const path = descendantPath(db, conversationId, target);
    if (!path.length) throw new LearningInputError('消息内容无效。');
    const current = readBranchPath(db, conversationId) ?? [];
    if (path.length !== current.length || path.some((id, index) => id !== current[index])) {
      writeBranchPath(db, conversationId, path);
      invalidateConversationCheckpoint(db, conversationId, now);
    }
    return path;
  });
}

/** 删除会话、数据目录里的课件副本、截图、界面消息与模型上下文（外键级联）；用户磁盘上的课件不动。 */
export function deleteSession(db: Db, dataDir: string, sessionId: string): void {
  if (!isUuid(sessionId)) throw new LearningNotFoundError('会话不存在。');
  const row = db.get<{ file_type: DocumentType; file_path: string | null }>('SELECT file_type, file_path FROM sessions WHERE id = ?', [sessionId]);
  if (!row) throw new LearningNotFoundError('会话不存在。');
  const attachments = db.all<{ id: string; media_type: ImageMediaType }>('SELECT id, media_type FROM attachments WHERE session_id = ?', [sessionId]);
  db.run('DELETE FROM sessions WHERE id = ?', [sessionId]);
  if (row.file_path === null) removeDocument(db, dataDir, sessionId, row.file_type);
  for (const attachment of attachments) rmSync(attachmentPath(dataDir, attachment.id, attachment.media_type), { force: true });
}

/** 新开一个对话（对话栏的「+」），排在最右边。 */
export function createConversation(db: Db, sessionId: string, id: unknown, now = Date.now()): ConversationView {
  const conversationId = parse(Uuid, id, '对话信息无效。');
  return db.transaction(() => {
    lockSession(db, sessionId);
    if (db.get('SELECT 1 FROM conversations WHERE id = ?', [conversationId])) throw new LearningConflictError('对话已存在。');
    db.run(
      `INSERT INTO conversations (id, session_id, position, created_at)
       VALUES (?, ?, (SELECT coalesce(max(position), -1) + 1 FROM conversations WHERE session_id = ?), ?)`,
      [conversationId, sessionId, sessionId, now],
    );
    return { id: conversationId, createdAt: now };
  });
}

/**
 * 关闭一个对话：删除它的问答、模型上下文与检查点（外键级联），以及仅由这个对话引用的截图。
 * 会话至少保留一个对话；还没发送的截图不属于任何对话，不受影响。
 */
export function deleteConversation(db: Db, dataDir: string, sessionId: string, conversationId: string): void {
  const removed = db.transaction(() => {
    lockSession(db, sessionId);
    if (!isUuid(conversationId) || !db.get('SELECT 1 FROM conversations WHERE id = ? AND session_id = ?', [conversationId, sessionId])) {
      throw new LearningNotFoundError(CONVERSATION_MISSING);
    }
    if (Number(db.get<{ count: number }>('SELECT count(*) AS count FROM conversations WHERE session_id = ?', [sessionId])?.count) <= 1) {
      throw new LearningConflictError('会话至少要保留一个对话。');
    }
    const attachments = db.all<{ id: string; media_type: ImageMediaType }>(
      `DELETE FROM attachments WHERE session_id = ? AND id IN (
         SELECT json_each.value FROM messages, json_each(messages.attachments_json) WHERE messages.conversation_id = ?
         EXCEPT
         SELECT json_each.value FROM messages, json_each(messages.attachments_json)
          WHERE messages.session_id = ? AND messages.conversation_id IS NOT ?
       ) RETURNING id, media_type`,
      [sessionId, conversationId, sessionId, conversationId],
    );
    db.run('DELETE FROM conversations WHERE id = ?', [conversationId]);
    return attachments;
  });
  for (const attachment of removed) rmSync(attachmentPath(dataDir, attachment.id, attachment.media_type), { force: true });
}

const SNIPPET_RADIUS = 40;
const SEARCH_LIMIT = 50;

/** 第一处命中左右各 radius 个字符的单行摘录（同原前端 matchSnippet）。 */
export function matchSnippet(text: string, query: string, radius = SNIPPET_RADIUS): string {
  const raw = text.trim();
  const index = raw.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return '';
  const start = Math.max(0, index - radius);
  const end = Math.min(raw.length, index + query.length + radius);
  return `${start > 0 ? '…' : ''}${raw.slice(start, end).replace(/[\r\n]+/g, ' ')}${end < raw.length ? '…' : ''}`;
}

/**
 * 侧栏「搜索聊天」：空查询返回最近会话；否则依次按会话名、课件文件名、消息正文（问答与讲解）
 * 匹配，最近更新在前。messageCount 只数问答（讲解不算对话）。
 */
export function searchSessions(db: Db, query: unknown): SessionSearchRow[] {
  const q = typeof query === 'string' ? query.trim() : '';
  const count = "(SELECT count(*) FROM messages m WHERE m.session_id = s.id AND m.kind <> 'explain' AND m.content <> '')";
  const base = `SELECT s.id, s.title, s.file_name, s.file_type, s.updated_at, ${count} AS message_count`;
  const toRow = (row: Record<string, unknown>, matchKind: SessionSearchRow['matchKind'], snippet: string): SessionSearchRow => ({
    id: String(row['id']), title: String(row['title']), fileName: String(row['file_name']), fileType: row['file_type'] as DocumentType,
    updatedAt: Number(row['updated_at']), messageCount: Number(row['message_count']), matchKind, snippet,
  });
  if (!q) {
    const rows = db.all(`${base} FROM sessions s ORDER BY s.updated_at DESC, s.id ASC LIMIT ${SEARCH_LIMIT}`);
    return rows.map(row => toRow(row, 'title', ''));
  }
  // instr 按字面搜索，避免 LIKE 的模式长度上限，也不用转义 %、_ 和反斜杠。
  const rows = db.all(
    `${base},
       CASE WHEN instr(lower(s.title), needle) THEN 'title' WHEN instr(lower(s.file_name), needle) THEN 'file' ELSE 'message' END AS match_kind,
       CASE WHEN instr(lower(s.title), needle) OR instr(lower(s.file_name), needle) THEN NULL ELSE
         (SELECT m.content FROM messages m WHERE m.session_id = s.id AND instr(lower(m.content), needle)
          ORDER BY m.sequence ASC, m.id ASC LIMIT 1) END AS matched_content
     FROM sessions s CROSS JOIN (SELECT lower(?) AS needle)
     WHERE instr(lower(s.title), needle) OR instr(lower(s.file_name), needle)
       OR EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id AND instr(lower(m.content), needle))
     ORDER BY s.updated_at DESC, s.id ASC LIMIT ${SEARCH_LIMIT}`,
    [q],
  );
  return rows.map((row) => {
    const kind = row['match_kind'] as SessionSearchRow['matchKind'];
    if (kind === 'file') return toRow(row, kind, String(row['file_name']));
    if (kind === 'message') return toRow(row, kind, matchSnippet(String(row['matched_content'] ?? ''), q));
    return toRow(row, kind, '');
  });
}
