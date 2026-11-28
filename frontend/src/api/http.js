// The app's single HTTP boundary: adds Accept-Language to every request and
// translates known server messages for an English UI. Two entry points sit on
// top of it — `apiCall` for JSON/file requests (used by the learning store)
// and `fetchStream` for the chat stream.
import axios from 'axios'
import { locale, t } from '@/i18n/Index.js'
import { localizeServerText } from './ServerText.js'

export const http = axios.create({
  baseURL: '/',
  timeout: 30000,
})

http.interceptors.request.use((config) => {
  config.headers = config.headers || {}
  config.headers['Accept-Language'] = locale.value
  return config
})

/** Error text from the server envelope; `fallback` when it carries none. */
export function errorText(data, fallback) {
  if (typeof data === 'string' && data.trim()) return localizeServerText(data.trim())
  if (!data || typeof data !== 'object') return fallback
  const raw = data.error === 'database_unavailable' ? data.message : data.error
  const message = (typeof raw === 'string' && raw.trim()) || (typeof data.message === 'string' && data.message.trim()) || ''
  return message ? localizeServerText(message) : fallback
}

http.interceptors.response.use((resp) => {
  if (resp.data && typeof resp.data === 'object' && typeof resp.data.error === 'string') {
    resp.data.error = localizeServerText(resp.data.error)
  } else if (typeof resp.data === 'string' && resp.status >= 400) {
    resp.data = localizeServerText(resp.data)
  }
  return resp
})

/**
 * One JSON / file request: resolves with the response body (`{ok: true, ...}`
 * or a blob) on success; rejects with an Error carrying the server message
 * (localized) or `fallback`.
 */
export async function apiCall(method, url, options = {}, fallback = '') {
  let response
  try {
    response = await http.request({ method, url, validateStatus: () => true, ...options })
  } catch {
    throw new Error(fallback)
  }
  if (response.status === 200 && (options.responseType === 'blob' || response.data?.ok)) return response.data
  let data = response.data
  if (data instanceof Blob) {
    try { data = JSON.parse(await data.text()) } catch { data = null }
  }
  throw new Error(errorText(data, fallback))
}

/** Streaming entry (AI SDK UI message stream): hands the raw Response back, or throws the localized failure. */
export async function fetchStream(path, init = {}) {
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers)
  headers.set('Accept-Language', locale.value)
  const response = await fetch(path, { ...init, method, headers })
  if (!response.ok) {
    let data = null
    try {
      const type = response.headers.get('content-type') || ''
      data = type.includes('application/json') ? await response.json() : await response.text()
    } catch (_) { data = null }
    throw new Error(errorText(data, t('transport.modelUnavailable')))
  }
  return response
}
