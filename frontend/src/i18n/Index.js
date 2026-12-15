// Interface language: follow the browser (auto), Chinese, or English. The
// stored preference lives in /api/settings; localStorage only caches it so the
// first paint already uses the right language. Catalogs live in catalogs/*.js,
// each exporting { zh, en }; keys must match one-to-one and be globally unique.
import { createI18n } from 'vue-i18n'
import { ref } from 'vue'

const STORAGE_KEY = 'deckrush-ui-language'
const catalogs = import.meta.glob('./catalogs/*.js', { eager: true, import: 'default' })
const messages = { 'zh-CN': {}, en: {} }
for (const [path, catalog] of Object.entries(catalogs)) {
  const zhKeys = Object.keys(catalog.zh || {})
  const enKeys = Object.keys(catalog.en || {})
  if (zhKeys.length !== enKeys.length || zhKeys.some((key) => !(key in catalog.en))) {
    throw new Error(`Incomplete language catalog: ${path}`)
  }
  for (const key of zhKeys) {
    if (key in messages['zh-CN']) throw new Error(`Duplicate language key: ${key}`)
    messages['zh-CN'][key] = catalog.zh[key]
    messages.en[key] = catalog.en[key]
  }
}

function normalizeLocale(value) {
  return /^en(?:-|$)/i.test(String(value || '')) ? 'en' : 'zh-CN'
}
function browserLocale() {
  if (typeof navigator === 'undefined') return 'zh-CN'
  const languages = [...(navigator.languages || []), navigator.language]
  for (const language of languages) {
    if (/^(en|zh)(?:-|$)/i.test(String(language || ''))) return normalizeLocale(language)
  }
  return 'zh-CN'
}
function normalizePreference(value) {
  return value === 'en' || value === 'zh-CN' ? value : 'auto'
}
function storedPreference() {
  if (typeof window === 'undefined') return 'auto'
  try { return normalizePreference(window.localStorage.getItem(STORAGE_KEY)) } catch (_) { return 'auto' }
}
function initialLocale() {
  if (typeof window !== 'undefined') {
    const query = new URLSearchParams(window.location.search).get('lang')
    if (query && /^(en(?:-.*)?|zh(?:-.*)?)$/i.test(query)) return normalizeLocale(query)
  }
  const preference = storedPreference()
  return preference === 'auto' ? browserLocale() : preference
}

const i18n = createI18n({
  legacy: false,
  globalInjection: true,
  messageResolver: (catalog, key) => Object.prototype.hasOwnProperty.call(catalog, key) ? catalog[key] : null,
  locale: initialLocale(),
  fallbackLocale: 'zh-CN',
  messages,
})

export const locale = i18n.global.locale
export const languagePreference = ref(storedPreference())

/** Change the effective locale and keep the document metadata in sync. */
export function setLocale(value) {
  locale.value = normalizeLocale(value)
  if (typeof document === 'undefined') return
  document.documentElement.lang = locale.value
  const path = document.location.pathname
  const title = path === '/settings' ? t('settings.title') : path === '/search' ? t('nav.search') : ''
  document.title = title ? `${title} · ${t('common.appName')}` : t('common.appName')
}

function persistPreference(value) {
  if (typeof window === 'undefined') return
  try {
    if (value === 'auto') window.localStorage.removeItem(STORAGE_KEY)
    else window.localStorage.setItem(STORAGE_KEY, value)
  } catch (_) { /* Private browsing may disable storage. */ }
}

/** Switch the language preference (`auto` | `zh-CN` | `en`) and apply it. */
export function setLanguagePreference(value) {
  const preference = normalizePreference(value)
  languagePreference.value = preference
  persistPreference(preference)
  setLocale(preference === 'auto' ? browserLocale() : preference)
}

export function t(key, params) { return i18n.global.t(key, params || {}) }

/** Called once before the app mounts; also follows browser changes in `auto`. */
export function initLocale() {
  if (typeof window === 'undefined') return
  setLocale(locale.value)
  window.addEventListener('languagechange', () => {
    if (languagePreference.value === 'auto') setLocale(browserLocale())
  })
}

export default i18n
