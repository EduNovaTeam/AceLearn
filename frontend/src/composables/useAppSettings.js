// App-wide settings (`/api/settings`): the single source of truth for theme,
// language, model and capability toggles. Loaded once at boot; the settings
// window and the theme picker persist changes through `saveAppSettings`, which
// keeps the in-memory copy in sync with what the server stored.
import { readonly, ref } from 'vue'
import { apiGetSettings, apiUpdateSettings } from '@/api/Index.js'
import { applyTheme } from '@/theme/ThemeRuntime.js'
import { isKnownThemeKey } from '@/theme/ThemeRegistry.js'
import { setLanguagePreference } from '@/i18n/Index.js'

const settings = ref(null)
const loadError = ref('')
const loading = ref(true)
let loaded = false
let pending = null

/** Apply a server settings payload to the theme runtime and the interface language. */
function applyAppSettings(value) {
  if (!value || typeof value !== 'object') return
  settings.value = value
  if (value.theme && isKnownThemeKey(value.theme)) applyTheme(value.theme)
  if (value.language) setLanguagePreference(value.language)
}

/**
 * Load `/api/settings` once. A failed load leaves `loadError` set so the shell
 * can show the service-unavailable state; calling again retries.
 */
export function ensureAppSettings() {
  if (loaded) return Promise.resolve(settings.value)
  if (pending) return pending
  pending = (async () => {
    loading.value = true
    const result = await apiGetSettings()
    if (result.ok) {
      loadError.value = ''
      loaded = true
      applyAppSettings(result.settings)
    } else {
      loadError.value = result.error || ''
    }
    loading.value = false
    pending = null
    return settings.value
  })()
  return pending
}

// Refresh in place: a late response must not undo a newer save or unmount a live reader on failure.
let refreshId = 0
export async function refreshAppSettings() {
  const id = ++refreshId
  if (pending) await pending
  const result = await apiGetSettings()
  if (id !== refreshId) return
  if (result.ok) applyAppSettings(result.settings)
  else return result.error
}

// Serialize all patches (including theme changes). Closing the window must also wait for blur-triggered writes.
const saving = ref(false)
let writeQueue = Promise.resolve()
export function saveAppSettings(patch) {
  saving.value = true
  const run = writeQueue.then(async () => {
    const result = await apiUpdateSettings(patch)
    if (result.ok) applyAppSettings(result.settings)
    return result
  })
  const finish = () => { if (writeQueue === tail) saving.value = false }
  const tail = run.then(finish, finish)
  writeQueue = tail
  return run
}

export function useAppSettings() {
  return { settings: readonly(settings), loadError: readonly(loadError), loading: readonly(loading), saving: readonly(saving) }
}
