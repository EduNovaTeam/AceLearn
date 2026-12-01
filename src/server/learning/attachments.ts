/**
 * 提问附带的截图（对话输入框左侧的「截图」）：图片存 <dataDir>/attachments/<id>.<png|jpg>，归属记在 attachments 表
 * （随会话级联删除），提问的界面消息按 id 引用它们（messages.attachments_json）。
 *
 * - 截图确认后立即上传落盘；只有还没随问题发出的截图可以删除。
 * - 没被任何消息引用的截图（移除、换会话或关闭程序时还没发出）在应用启动（GET /api/learning/state）时清理，
 *   数据目录里没有记录的残留文件一并删除。
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { imageMediaType, MAX_IMAGE_BYTES, type ImageMediaType } from '@/lib/images';
import { attachmentPath, attachmentsDir, type Db } from '@/server/db';
import { isUuid, LearningConflictError, LearningInputError, LearningNotFoundError, SESSION_MISSING } from './store';

export const ATTACHMENT_MISSING = '截图不存在或已被删除。';
export const INVALID_ATTACHMENT = '截图必须是 PNG 或 JPEG 图片，且不超过 2 MB。';

export interface AttachmentView { id: string; mediaType: ImageMediaType }

/** 截图已被同一会话里的某条界面消息引用（随问题发送过）。 */
const REFERENCED = `EXISTS (SELECT 1 FROM messages, json_each(messages.attachments_json)
  WHERE messages.session_id = attachments.session_id AND json_each.value = attachments.id)`;

function attachmentRow(db: Db, sessionId: string, id: string): { media_type: ImageMediaType } | undefined {
  if (!isUuid(sessionId) || !isUuid(id)) return undefined;
  return db.get<{ media_type: ImageMediaType }>('SELECT media_type FROM attachments WHERE id = ? AND session_id = ?', [id, sessionId]);
}

/** 保存一张截图：按文件头识别 PNG / JPEG，先原子写文件再写记录，记录失败时清理文件。 */
export function saveAttachment(db: Db, dataDir: string, sessionId: string, content: Uint8Array, now = Date.now()): AttachmentView {
  const mediaType = content.length <= MAX_IMAGE_BYTES ? imageMediaType(content) : null;
  if (!mediaType) throw new LearningInputError(INVALID_ATTACHMENT);
  if (!isUuid(sessionId) || !db.get('SELECT 1 FROM sessions WHERE id = ?', [sessionId])) throw new LearningNotFoundError(SESSION_MISSING);
  const id = randomUUID();
  const target = attachmentPath(dataDir, id, mediaType);
  const temporary = `${target}.tmp-${randomUUID()}`;
  writeFileSync(temporary, content, { mode: 0o600 });
  renameSync(temporary, target);
  try {
    db.run(
      'INSERT INTO attachments (id, session_id, media_type, byte_size, created_at) VALUES (?, ?, ?, ?, ?)',
      [id, sessionId, mediaType, content.length, now],
    );
  } catch (cause) {
    rmSync(target, { force: true });
    throw cause;
  }
  return { id, mediaType };
}

/** 一张截图的内容；不存在或不属于该会话时为 null。 */
export function readAttachment(db: Db, dataDir: string, sessionId: string, id: string): { content: Uint8Array; mediaType: ImageMediaType } | null {
  const row = attachmentRow(db, sessionId, id);
  if (!row) return null;
  try {
    return { content: readFileSync(attachmentPath(dataDir, id, row.media_type)), mediaType: row.media_type };
  } catch {
    return null;
  }
}

/** 随问题发送给模型的截图（data URL，按 ids 的顺序）；任一张不存在时为 null。 */
export function attachmentImages(db: Db, dataDir: string, sessionId: string, ids: readonly string[]): string[] | null {
  const images: string[] = [];
  for (const id of ids) {
    const image = readAttachment(db, dataDir, sessionId, id);
    if (!image) return null;
    images.push(`data:${image.mediaType};base64,${Buffer.from(image.content).toString('base64')}`);
  }
  return images;
}

/** 删除一张还没随问题发出的截图（输入框上方移除）；已随问题发送的不能删。 */
export function deleteAttachment(db: Db, dataDir: string, sessionId: string, id: string): void {
  const row = attachmentRow(db, sessionId, id);
  if (!row) throw new LearningNotFoundError(ATTACHMENT_MISSING);
  if (db.get(`SELECT 1 FROM attachments WHERE id = ? AND ${REFERENCED}`, [id])) {
    throw new LearningConflictError('截图已随问题发送，不能删除。');
  }
  db.run('DELETE FROM attachments WHERE id = ?', [id]);
  rmSync(attachmentPath(dataDir, id, row.media_type), { force: true });
}

/** 启动清理：删除没被任何消息引用的截图，以及数据目录里没有记录的残留文件。返回删除的文件数。 */
export function sweepAttachments(db: Db, dataDir: string): number {
  db.run(`DELETE FROM attachments WHERE NOT ${REFERENCED}`);
  const kept = new Set(db.all<{ id: string; media_type: ImageMediaType }>('SELECT id, media_type FROM attachments')
    .map(row => basename(attachmentPath(dataDir, row.id, row.media_type))));
  let removed = 0;
  for (const name of readdirSync(attachmentsDir(dataDir))) {
    if (kept.has(name)) continue;
    rmSync(join(attachmentsDir(dataDir), name), { force: true, recursive: true });
    removed += 1;
  }
  return removed;
}
