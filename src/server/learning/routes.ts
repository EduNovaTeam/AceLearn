/**
 * /api/learning/**：浏览器学习区的存储边界（原 IndexedDB）。单用户本地应用，没有登录与 CSRF；
 * 写请求仍受本机安全中间件约束（见 security.ts）。
 */
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import type { Hono } from 'hono';
import { MAX_IMAGE_BYTES } from '@/lib/images';
import type { AppBindings, AppContext } from '@/server/app';
import { readBody, readJsonObject } from '@/server/http/request';
import { fail, ok } from '@/server/http/respond';
import {
  ATTACHMENT_MISSING, INVALID_ATTACHMENT, deleteAttachment, readAttachment, saveAttachment, sweepAttachments,
} from './attachments';
import {
  DOCUMENT_MIME, DOCUMENT_MISSING, LearningConflictError, LearningInputError, LearningNotFoundError, SESSION_MISSING,
  createConversation, createSession, deleteConversation, deleteSession, documentFile, editQuestion, listSessions, markdownAsset,
  newSessionInput, openSession, readSettings, relinkDocument, renameSession, saveMessages, savePosition, saveSettings,
  reorderConversations, reorderSessions, searchSessions, selectBranch, sessionTitle, setTotalPages, stopUnfinishedMessages, type DocumentSource,
} from './store';
import { TRANSLATION_FAILURE, cachedTranslation, saveTranslation, translateBlocks, translationInput } from './translation';

/** 消息批量写入的请求体上限（一轮问答或一条长讲解远小于它）。 */
const MESSAGES_BODY_BYTES = 4 * 1024 * 1024;
/** 整页原文（含 Markdown 长节）、稳定块 ID 与 JSON 转义的总请求体上限。 */
const TRANSLATION_BODY_BYTES = 4 * 1024 * 1024;
/** 截图上传只收图片本身（请求体就是 PNG / JPEG 字节）。 */
const SCREENSHOT_TYPES: Record<string, true> = { 'image/png': true, 'image/jpeg': true };

/** 存储层的业务错误映射为状态码；其它异常交给 app.onError（500）。 */
export async function guarded(work: () => Response | Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (cause) {
    if (cause instanceof LearningInputError) return fail(cause.message, 400);
    if (cause instanceof LearningNotFoundError) return fail(cause.message, 404);
    if (cause instanceof LearningConflictError) return fail(cause.message, 409);
    throw cause;
  }
}

export function registerLearningRoutes(app: Hono<AppBindings>, context: AppContext): void {
  const { db, dataDir } = context;

  /** 应用启动：收尾未完成的生成、清理没随问题发出的截图，返回偏好与会话列表。 */
  app.get('/api/learning/state', () => {
    stopUnfinishedMessages(db);
    sweepAttachments(db, dataDir);
    return ok({ settings: readSettings(db), sessions: listSessions(db) });
  });

  app.get('/api/learning/sessions', () => ok({ sessions: listSessions(db) }));

  app.put('/api/learning/sessions/order', async (c) => {
    const data = await readJsonObject(c.req.raw);
    return guarded(() => ok({ sessions: reorderSessions(db, data?.['ids']) }));
  });

  /**
   * POST /api/learning/sessions 新建会话。桌面版发 JSON `{session, filePath}`：只记录课件在磁盘上的路径；
   * 浏览器（没有文件路径）发 multipart `session` + `file`：课件存一份到数据目录。课件大小不设上限。
   */
  app.post('/api/learning/sessions', async (c) => {
    const source = await documentSource(c.req.raw);
    if (!source) return fail('会话信息无效。', 400);
    return guarded(() => ok({ session: createSession(db, dataDir, newSessionInput(source.meta), source.document) }));
  });

  app.get('/api/learning/sessions/search', (c) => ok({ rows: searchSessions(db, new URL(c.req.url).searchParams.get('q')) }));

  app.get('/api/learning/sessions/:sessionId', (c) => {
    const opened = openSession(db, dataDir, c.req.param('sessionId'));
    return opened ? ok(opened) : fail(SESSION_MISSING, 404);
  });

  /** 课件原件，按流读出；找不到课件文件时 410（会话仍在，可以重新选择文件）。 */
  app.get('/api/learning/sessions/:sessionId/file', (c) => {
    const document = documentFile(db, dataDir, c.req.param('sessionId'));
    if (!document) return fail(SESSION_MISSING, 404);
    if (document === 'missing') return fail(DOCUMENT_MISSING, 410);
    const body = Readable.toWeb(createReadStream(document.path)) as ReadableStream<Uint8Array>;
    return new Response(body, {
      headers: {
        'Content-Type': DOCUMENT_MIME[document.fileType],
        'Content-Length': String(document.size),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  /** PUT /api/learning/sessions/:sessionId/file：重新选择课件（JSON `{filePath}` 或 multipart `file`），类型须与原课件相同。 */
  app.put('/api/learning/sessions/:sessionId/file', async (c) => {
    const source = await documentSource(c.req.raw);
    if (!source) return fail('会话信息无效。', 400);
    const sessionId = c.req.param('sessionId');
    return guarded(() => {
      relinkDocument(db, dataDir, sessionId, source.document);
      return ok({ workspace: openSession(db, dataDir, sessionId)?.workspace ?? null });
    });
  });

  /**
   * GET /api/learning/sessions/:sessionId/asset?src=：Markdown 课件里相对路径的图片、音频与视频（相对课件所在目录，只限
   * 这些媒体类型）。支持单段 Range，音视频可以拖动进度。
   */
  app.get('/api/learning/sessions/:sessionId/asset', (c) => {
    const asset = markdownAsset(db, c.req.param('sessionId'), new URL(c.req.url).searchParams.get('src'));
    if (!asset) return fail('文件不存在。', 404);
    const headers: Record<string, string> = {
      'Content-Type': asset.mediaType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-cache',
      'X-Content-Type-Options': 'nosniff',
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range')?.trim() ?? '');
    if (range && (range[1] || range[2]) && asset.size > 0) {
      const start = range[1] ? Number(range[1]) : Math.max(0, asset.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), asset.size - 1) : asset.size - 1;
      if (start > end || start >= asset.size) {
        return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${asset.size}` } });
      }
      return new Response(Readable.toWeb(createReadStream(asset.path, { start, end })) as ReadableStream<Uint8Array>, {
        status: 206,
        headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${asset.size}` },
      });
    }
    return new Response(Readable.toWeb(createReadStream(asset.path)) as ReadableStream<Uint8Array>, {
      headers: { ...headers, 'Content-Length': String(asset.size) },
    });
  });

  /** PUT /api/learning/sessions/:sessionId/pages {totalPages}：课件页数变了（文件被修改过）时按实际页数更新。 */
  app.put('/api/learning/sessions/:sessionId/pages', async (c) => {
    const data = await readJsonObject(c.req.raw);
    const sessionId = c.req.param('sessionId');
    return guarded(() => ok({ totalPages: setTotalPages(db, sessionId, data?.['totalPages']) }));
  });

  app.patch('/api/learning/sessions/:sessionId', async (c) => {
    const data = await readJsonObject(c.req.raw);
    const sessionId = c.req.param('sessionId');
    return guarded(() => ok({ session: renameSession(db, sessionId, sessionTitle(data?.['title'])) }));
  });

  app.delete('/api/learning/sessions/:sessionId', (c) => guarded(() => {
    deleteSession(db, dataDir, c.req.param('sessionId'));
    return ok();
  }));

  app.put('/api/learning/sessions/:sessionId/position', async (c) => {
    const data = await readJsonObject(c.req.raw);
    if (!data) return fail('请求格式错误', 400);
    const sessionId = c.req.param('sessionId');
    return guarded(() => {
      savePosition(db, sessionId, data['documentId'], data['currentPage']);
      return ok();
    });
  });

  app.put('/api/learning/sessions/:sessionId/messages', async (c) => {
    const data = await readJsonObject(c.req.raw, MESSAGES_BODY_BYTES);
    if (!data) return fail('请求格式错误', 400);
    const sessionId = c.req.param('sessionId');
    return guarded(() => ok({ saved: saveMessages(db, sessionId, data['messages']) }));
  });

  /** POST /api/learning/sessions/:sessionId/conversations {id}：新开一个对话（对话栏的标签页），返回 {conversation}。 */
  app.post('/api/learning/sessions/:sessionId/conversations', async (c) => {
    const data = await readJsonObject(c.req.raw);
    if (!data) return fail('请求格式错误', 400);
    const sessionId = c.req.param('sessionId');
    return guarded(() => ok({ conversation: createConversation(db, sessionId, data['id']) }));
  });

  app.put('/api/learning/sessions/:sessionId/conversations/order', async (c) => {
    const data = await readJsonObject(c.req.raw);
    return guarded(() => {
      reorderConversations(db, c.req.param('sessionId'), data?.['ids']);
      return ok();
    });
  });

  /** 关闭一个对话：连同它的问答、模型上下文与这些问答发送过的截图一起删除；会话的最后一个对话不能关闭（409）。 */
  app.delete('/api/learning/sessions/:sessionId/conversations/:conversationId', (c) => guarded(() => {
    deleteConversation(db, dataDir, c.req.param('sessionId'), c.req.param('conversationId'));
    return ok();
  }));

  /**
   * POST /api/learning/sessions/:sessionId/conversations/:conversationId/questions/:messageId/edit {text, quotes?, attachments?}：
   * 编辑提问并创建新分支，页码不变；省略引用/截图时沿用原问题，空数组清空，完全未变时 changed=false。
   */
  app.post('/api/learning/sessions/:sessionId/conversations/:conversationId/questions/:messageId/edit', async (c) => {
    const data = await readJsonObject(c.req.raw);
    if (!data) return fail('请求格式错误', 400);
    const { sessionId, conversationId, messageId } = c.req.param();
    return guarded(() => ok({ ...editQuestion(db, sessionId, conversationId, messageId, data['text'], data) }));
  });

  /**
   * PUT /api/learning/sessions/:sessionId/conversations/:conversationId/branch {messageId, requestId}：
   * 在该提问位置切换到兄弟分支（恢复它最近更新的后代），只写选择、不调用模型。
   */
  app.put('/api/learning/sessions/:sessionId/conversations/:conversationId/branch', async (c) => {
    const data = await readJsonObject(c.req.raw);
    if (!data) return fail('请求格式错误', 400);
    const { sessionId, conversationId } = c.req.param();
    return guarded(() => ok({
      branchPath: selectBranch(db, sessionId, conversationId, data['messageId'], data['requestId']),
    }));
  });

  /** POST /api/learning/sessions/:sessionId/attachments（请求体为 PNG / JPEG 字节）：保存一张提问截图，返回 {attachment: {id, mediaType}}。 */
  app.post('/api/learning/sessions/:sessionId/attachments', async (c) => {
    const mediaType = (c.req.header('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!Object.hasOwn(SCREENSHOT_TYPES, mediaType)) return fail(INVALID_ATTACHMENT, 400);
    const content = await readBody(c.req.raw, MAX_IMAGE_BYTES);
    if (!content) return fail(INVALID_ATTACHMENT, 413);
    const sessionId = c.req.param('sessionId');
    return guarded(() => ok({ attachment: saveAttachment(db, dataDir, sessionId, content) }));
  });

  /** 截图内容按 id 不变，可以长期缓存。 */
  app.get('/api/learning/sessions/:sessionId/attachments/:attachmentId', (c) => {
    const image = readAttachment(db, dataDir, c.req.param('sessionId'), c.req.param('attachmentId'));
    if (!image) return fail(ATTACHMENT_MISSING, 404);
    return new Response(image.content as Uint8Array<ArrayBuffer>, {
      headers: {
        'Content-Type': image.mediaType,
        'Content-Length': String(image.content.length),
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  app.delete('/api/learning/sessions/:sessionId/attachments/:attachmentId', (c) => guarded(() => {
    deleteAttachment(db, dataDir, c.req.param('sessionId'), c.req.param('attachmentId'));
    return ok();
  }));

  /**
   * POST /api/learning/sessions/:sessionId/translations {page, source, target, blocks}：
   * 「一键翻译」一页文本块的译文。与本次原文一致的缓存直接返回（cached: true，不调用模型）；
   * 否则用设置里的「翻译」模型翻译并写入缓存。
   */
  app.post('/api/learning/sessions/:sessionId/translations', async (c) => {
    const data = await readJsonObject(c.req.raw, TRANSLATION_BODY_BYTES);
    if (!data) return fail('请求格式错误', 400);
    const sessionId = c.req.param('sessionId');
    return guarded(async () => {
      const input = translationInput(data);
      const cached = cachedTranslation(db, sessionId, input);
      if (cached.complete) return ok({ ...cached, cached: true });
      const model = context.settings.resolve('translate');
      if (!model) return fail('尚未配置模型，请在「设置 → 模型」中填写接口地址、API Key 和模型。', 503);
      let result;
      try {
        result = await translateBlocks(model, input, cached, c.req.raw.signal,
          async page => { saveTranslation(db, sessionId, input, page); });
      } catch (cause) {
        if (!c.req.raw.signal.aborted) console.warn('[translation] model request failed:', cause);
        return fail(TRANSLATION_FAILURE, 503);
      }
      return ok({ ...result, cached: false });
    });
  });

  app.put('/api/learning/settings', async (c) => {
    const data = await readJsonObject(c.req.raw);
    if (!data) return fail('请求格式错误', 400);
    return guarded(() => ok({ settings: saveSettings(db, data) }));
  });
}

/** 新建 / 重新选择课件的请求体：JSON `{session?, filePath}`（只记路径），或 multipart `session?` + `file`（存副本）。 */
async function documentSource(request: Request): Promise<{ meta: unknown; document: DocumentSource } | null> {
  const type = (request.headers.get('content-type') ?? '').toLowerCase();
  if (type.startsWith('multipart/form-data')) {
    let form: FormData;
    try { form = await request.formData(); } catch { return null; }
    const meta = form.get('session'), file = form.get('file');
    if (!(file instanceof Blob)) return null;
    let parsed: unknown = null;
    try { parsed = typeof meta === 'string' ? JSON.parse(meta) : null; } catch { parsed = null; }
    return { meta: parsed, document: { content: new Uint8Array(await file.arrayBuffer()) } };
  }
  const data = await readJsonObject(request);
  if (!data || typeof data['filePath'] !== 'string') return null;
  return { meta: data['session'], document: { path: data['filePath'] } };
}
