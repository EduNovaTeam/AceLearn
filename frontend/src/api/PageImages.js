import { apiCall } from './http.js'
import { t } from '@/i18n/Index.js'

/** Respond to a live turn's one-use image nonce; images never enter the attachment store. */
export async function apiSendPageImage(id, image, signal) {
  await apiCall('post', `/api/chat/page-images/${encodeURIComponent(id)}`, { data: { image }, signal }, t('chat.screenshotFailed'))
}
