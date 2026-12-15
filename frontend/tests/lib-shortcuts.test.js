import { afterEach, expect, it, vi } from 'vitest'

async function bindings(platform) {
  vi.stubGlobal('navigator', { userAgentData: { platform } })
  return import('@/lib/shortcuts.js')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('uses Command on macOS but keeps Ctrl+Tab and leaves the logout shortcut alone', async () => {
  const { shortcutAction, resolveShortcuts, recordedShortcut } = await bindings('macOS')
  const current = resolveShortcuts()
  const key = (key, shiftKey = false) => shortcutAction({ key, metaKey: true, shiftKey }, current)
  expect(key(',')).toBe('settings')
  expect(key('Q', true)).toBeUndefined()
  expect(key('U', true)).toBe('quote')
  expect(current.labels.quote).toBe('⌘ + Shift + U')
  expect(key('Tab')).toBeUndefined()
  expect(key('/')).toBeUndefined()
  expect(shortcutAction({ key: 'Tab', ctrlKey: true, shiftKey: true }, current)).toBe('previousSession')
  expect(shortcutAction({ key: 'k', ctrlKey: true }, current)).toBeUndefined()
  expect(recordedShortcut({ key: 'Q', metaKey: true, shiftKey: true }, 'quote')).toBeNull()
  const rebound = resolveShortcuts({ quote: recordedShortcut({ key: 'j', metaKey: true }, 'quote') })
  expect(shortcutAction({ key: 'j', metaKey: true }, rebound)).toBe('quote')
  expect(rebound.labels.quote).toBe('⌘ + J')
})

it('normalizes shifted brackets and zoom keys, preserves editor commands, IME and unrelated modifiers', async () => {
  const { shortcutAction, resolveShortcuts } = await bindings('Windows')
  const current = resolveShortcuts()
  const key = (key, options = {}) => shortcutAction({ key, ctrlKey: true, ...options }, current)
  expect(key('{', { shiftKey: true })).toBe('previousChat')
  expect(key('}', { shiftKey: true })).toBe('nextChat')
  expect(key('+', { shiftKey: true })).toBe('zoomIn')
  expect(key('+')).toBe('zoomIn')
  expect(key('Q', { shiftKey: true })).toBe('quote')
  for (const blocked of [{ defaultPrevented: true }, { isComposing: true }, { keyCode: 229 }, { altKey: true }, { metaKey: true }]) {
    expect(key('e', blocked)).toBeUndefined()
  }
  const target = document.createElement('textarea')
  expect(key('End', { target })).toBeUndefined()
  expect(key('/', { target, ctrlKey: false })).toBeUndefined()
  expect(key('PageUp', { ctrlKey: false, target: { isContentEditable: true } })).toBeUndefined()
  expect(key('.', { target })).toBe('stop')
  expect(key('w')).toBeUndefined()
})
