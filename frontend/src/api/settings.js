import { t } from '@/i18n/Index.js'
import { http, errorText } from './http.js'

function networkError(err, fallbackKey) {
  return { ok: false, status: 0, error: t(err?.code === 'ECONNABORTED' ? 'transport.timeout' : fallbackKey) }
}

/** `GET /api/settings` — theme, language, model and capability settings. */
export async function apiGetSettings({ signal } = {}) {
  try {
    const resp = await http.get('/api/settings', { signal, validateStatus: () => true })
    const data = resp.data || {}
    if (resp.status === 200 && data.ok) return { ok: true, settings: data.settings }
    return { ok: false, status: resp.status, error: errorText(data, t('transport.settingsLoad')) }
  } catch (err) {
    return networkError(err, 'transport.settingsLoad')
  }
}

/** `PUT /api/settings` — partial patch, nested objects merge; returns the stored settings. */
export async function apiUpdateSettings(patch) {
  try {
    const resp = await http.put('/api/settings', patch || {}, { validateStatus: () => true })
    const data = resp.data || {}
    if (resp.status === 200 && data.ok) return { ok: true, settings: data.settings }
    return { ok: false, status: resp.status, error: errorText(data, t('transport.settingsSave')) }
  } catch (err) {
    return networkError(err, 'transport.settingsSave')
  }
}
