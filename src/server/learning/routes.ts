/**
 * /api/learning/**：浏览器学习区的存储边界（原 IndexedDB）。单用户本地应用，没有登录与 CSRF；
 * 写请求仍受本机安全中间件约束（见 security.ts）。
 */
import type { Hono } from 'hono';
import { MAX_IMAGE_BYTES } from '@/lib/images';
import type { AppBindings, AppContext } from '@/server/app';
import { readBody, readJsonObject } from '@/server/http/request';
import { fail, ok } from '@/server/http/respond';
import {
  ATTACHMENT_MISSING, INVALID_ATTACHMENT, deleteAttachment, readAttachment, saveAttachment, sweepAttachments,
} from './attachments';
import {
  DOCUMENT_MIME, LearningConflictError, LearningInputError, LearningNotFoundError, MAX_DOCUMENT_BYTES, SESSION_MISSING,
  createConversation, createSession, deleteConversation, deleteSession, listSessions, newSessionInput, openSession, readDocument,
  readSettings, renameSession, saveMessages, savePosition, saveSettings, searchSessions, sessionTitle, stopUnfinishedMessages,
} from './store';
import { TRANSLATION_FAILURE, cachedTranslation, saveTranslation, translateBlocks, translationInput } from './translation';

/** 消息批量写入的请求体上限（一轮问答或一条长讲解远小于它）。 */
const MESSAGES_BODY_BYTES = 4 * 1024 * 1024;
/** multipart 除课件外的开销（会话 JSON、分隔行）。 */
const UPLOAD_OVERHEAD_BYTES = 64 * 1024;
/** 一页文本块（最多 3 万字）的请求体上限。 */
const TRANSLATION_BODY_BYTES = 256 * 1024;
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

  app.post('/api/learning/sessions', async (c) => {
    const declared = Number(c.req.header('content-length'));
    if (Number.isFinite(declared) && declared > MAX_DOCUMENT_BYTES + UPLOAD_OVERHEAD_BYTES) {
      return fail('课件超过 100 MB，请选择较小的文件。', 413);
    }
    let form: FormData;
    try { form = await c.req.raw.formData(); } catch { return fail('会话信息无效。', 400); }
    const meta = form.get('session'), file = form.get('file');
    if (typeof meta !== 'string' || !(file instanceof Blob)) return fail('会话信息无效。', 400);
    if (file.size > MAX_DOCUMENT_BYTES) return fail('课件超过 100 MB，请选择较小的文件。', 413);
    return guarded(() => {
      let parsed: unknown;
      try { parsed = JSON.parse(meta); } catch { parsed = null; }
      return file.arrayBuffer().then((buffer) => {
        const session = createSession(db, dataDir, newSessionInput(parsed), new Uint8Array(buffer));
        return ok({ session });
      });
    });
  });

  app.get('/api/learning/sessions/search', (c) => ok({ rows: searchSessions(db, new URL(c.req.url).searchParams.get('q')) }));

  app.get('/api/learning/sessions/:sessionId', (c) => {
    const opened = openSession(db, c.req.param('sessionId'));
    return opened ? ok(opened) : fail(SESSION_MISSING, 404);
  });

  app.get('/api/learning/sessions/:sessionId/file', (c) => {
    const document = readDocument(db, dataDir, c.req.param('sessionId'));
    if (!document) return fail(SESSION_MISSING, 404);
    return new Response(document.content as Uint8Array<ArrayBuffer>, {
      headers: {
        'Content-Type': DOCUMENT_MIME[document.fileType],
        'Content-Length': String(document.content.length),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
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

  /** 关闭一个对话：连同它的问答、模型上下文与这些问答发送过的截图一起删除；会话的最后一个对话不能关闭（409）。 */
  app.delete('/api/learning/sessions/:sessionId/conversations/:conversationId', (c) => guarded(() => {
    deleteConversation(db, dataDir, c.req.param('sessionId'), c.req.param('conversationId'));
    return ok();
  }));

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
      if (cached) return ok({ translations: cached, cached: true });
      const model = context.settings.resolve('translate');
      if (!model) return fail('尚未配置模型，请在「设置 → 模型」中填写接口地址、API Key 和模型。', 503);
      let translations: string[];
      try {
        translations = await translateBlocks(model, input, c.req.raw.signal);
      } catch (cause) {
        if (!c.req.raw.signal.aborted) console.warn('[translation] model request failed:', cause);
        return fail(TRANSLATION_FAILURE, 503);
      }
      saveTranslation(db, sessionId, input, translations);
      return ok({ translations, cached: false });
    });
  });

  app.put('/api/learning/settings', async (c) => {
    const data = await readJsonObject(c.req.raw);
    if (!data) return fail('请求格式错误', 400);
    return guarded(() => ok({ settings: saveSettings(db, data) }));
  });
}
