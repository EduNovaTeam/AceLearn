// 「一键翻译」接口（/api/learning/sessions/:id/translations）。失败抛出带服务端（已本地化）文案的 Error。
import { apiCall } from './http.js'
import { t } from '@/i18n/Index.js'

/**
 * 一页文本块的译文（与 blocks 一一对应）。命中服务端缓存时不调用模型。
 * @param {string} sessionId
 * @param {{ page: number, source: string, target: string, blocks: Array<{id: string, text: string}>, fragment?: {pageHash: string, index: number} }} body
 * @param {AbortSignal} [signal]
 * @returns {Promise<{blocks: Array<{id: string, status: string, text?: string}>, complete: boolean, error?: string}>}
 */
export async function apiTranslatePage(sessionId, body, signal) {
  const url = `/api/learning/sessions/${encodeURIComponent(sessionId)}/translations`
  // 模型翻译可能超过默认的 30 秒请求超时。
  return apiCall('post', url, { data: body, signal, timeout: 0 }, t('translation.failed'))
}
