// 提问附带的截图（/api/learning/sessions/:id/attachments）。失败抛出带服务端（已本地化）文案的 Error。
import { apiCall } from './http.js'
import { t } from '@/i18n/Index.js'

const attachmentsPath = sessionId => `/api/learning/sessions/${encodeURIComponent(sessionId)}/attachments`

/** 一张截图的地址（<img src>，内容按 id 不变）。 */
export function attachmentUrl(sessionId, attachmentId) {
  return `${attachmentsPath(sessionId)}/${encodeURIComponent(attachmentId)}`
}

/**
 * 上传一张截图（PNG / JPEG），返回 { id, mediaType }。
 * @param {string} sessionId
 * @param {Blob} image
 */
export async function apiUploadAttachment(sessionId, image) {
  const options = { data: image, headers: { 'Content-Type': image.type } }
  return (await apiCall('post', attachmentsPath(sessionId), options, t('chat.screenshotFailed'))).attachment
}

/** 删除一张还没随问题发出的截图。 */
export async function apiDeleteAttachment(sessionId, attachmentId) {
  await apiCall('delete', attachmentUrl(sessionId, attachmentId), {}, t('chat.screenshotFailed'))
}
