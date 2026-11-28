// Reactive theme runtime — single source of truth for the active theme.
// ThemePicker and App.vue subscribe via `useThemeRuntime()`. `applyTheme(key)`
// re-installs CSS custom properties on <html>, recomputes Naive UI overrides,
// flips `color-scheme`, and caches the choice in localStorage. Persisting the
// choice to /api/settings is the caller's job (the picker rolls back to the
// previous key when the server refuses the change).

import { reactive, readonly } from 'vue'
import { installThemeVars, buildNaiveOverrides } from './DefaultTheme.js'
import { getTheme, DEFAULT_THEME_KEY, isKnownThemeKey } from './ThemeRegistry.js'

const STORAGE_KEY = 'deckrush-theme-key'

function readStoredKey() {
  if (typeof window === 'undefined') return null
  try {
    const v = window.localStorage.getItem(STORAGE_KEY)
    return v && isKnownThemeKey(v) ? v : null
  } catch (_) {
    return null
  }
}

function writeStoredKey(key) {
  if (typeof window === 'undefined') return
  try { window.localStorage.setItem(STORAGE_KEY, key) } catch (_) {}
}

// Cross-tab sync: another tab switching the theme hot-updates this one, so
// two tabs never disagree about the palette.
let storageListenerInstalled = false
function installStorageSync() {
  if (storageListenerInstalled || typeof window === 'undefined') return
  storageListenerInstalled = true
  try {
    window.addEventListener('storage', (evt) => {
      if (evt.key !== STORAGE_KEY) return
      const next = evt.newValue && isKnownThemeKey(evt.newValue) ? evt.newValue : null
      if (!next) return
      applyState(getTheme(next))
    })
  } catch (_) { /* ignore unavailable storage events */ }
}

const state = reactive({
  key: DEFAULT_THEME_KEY,
  scheme: 'light',
  meta: null,
  tokens: null,
  overrides: {},
})

function applyState(theme) {
  state.key = theme.meta.key
  state.scheme = theme.meta.scheme
  state.meta = theme.meta
  state.tokens = theme.tokens
  state.overrides = buildNaiveOverrides(theme.tokens)
  if (typeof document !== 'undefined') {
    installThemeVars(document.documentElement, theme.tokens)
    document.documentElement.setAttribute('data-theme', theme.meta.key)
    // `data-scheme` is the stable hook CSS uses to branch hover/active
    // shading by light vs dark themes (e.g. confirm-delete button shading).
    document.documentElement.setAttribute('data-scheme', theme.meta.scheme)
    document.documentElement.style.colorScheme = theme.meta.scheme
  }
}

/**
 * Bootstrap the runtime from localStorage so the first paint already uses
 * the last-chosen theme (no default→stored flicker). Called once from main.js,
 * before the Vue app is mounted; /api/settings refines it afterwards.
 */
export function initThemeFromCache() {
  installStorageSync()
  const stored = readStoredKey() || DEFAULT_THEME_KEY
  applyState(getTheme(stored))
}

/**
 * Switch to another theme by key. Unknown keys fall back to the default
 * palette instead of blowing up the UI.
 */
export function applyTheme(key) {
  const theme = getTheme(key)
  applyState(theme)
  writeStoredKey(theme.meta.key)
  return theme
}

/** Reactive accessor consumed by App.vue and ThemePicker.vue; read-only. */
export function useThemeRuntime() {
  return readonly(state)
}

export { DEFAULT_THEME_KEY }
