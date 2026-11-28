/**
 * /api/learning/**：浏览器学习区的存储边界（原 IndexedDB）。单用户本地应用，没有登录与 CSRF；
 * 写请求仍受本机安全中间件约束（见 security.ts）。
 */
import type { Hono } from 'hono';
import type { AppBindings, AppContext } from '@/server/app';
import { readJsonObject } from '@/server/http/request';
import { fail, ok } from '@/server/http/respond';
import {
  DOCUMENT_MIME, LearningConflictError, LearningInputError, LearningNotFoundError, MAX_DOCUMENT_BYTES, SESSION_MISSING,
  createSession, deleteSession, listSessions, newSessionInput, openSession, readDocument, readSettings, renameSession,
  saveMessages, savePosition, saveSettings, searchSessions, sessionTitle, stopUnfinishedMessages,
} from './store';

/** 消息批量写入的请求体上限（一轮问答或一条长讲解远小于它）。 */
const MESSAGES_BODY_BYTES = 4 * 1024 * 1024;
/** multipart 除课件外的开销（会话 JSON、分隔行）。 */
const UPLOAD_OVERHEAD_BYTES = 64 * 1024;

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

  /** 应用启动：收尾未完成的生成，返回偏好与会话列表。 */
  app.get('/api/learning/state', () => {
    stopUnfinishedMessages(db);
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

  app.put('/api/learning/settings', async (c) => {
    const data = await readJsonObject(c.req.raw);
    if (!data) return fail('请求格式错误', 400);
    return guarded(() => ok({ settings: saveSettings(db, data) }));
  });
}
