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
  const { shortcutAction, shortcutLabels } = await bindings('macOS')
  const key = (key, shiftKey = false) => shortcutAction({ key, metaKey: true, shiftKey })
  expect(key(',')).toBe('settings')
  expect(key('Q', true)).toBeUndefined()
  expect(key('U', true)).toBe('quote')
  expect(shortcutLabels.quote).toBe('⌘ + Shift + U')
  expect(key('Tab')).toBeUndefined()
  expect(shortcutAction({ key: 'Tab', ctrlKey: true, shiftKey: true })).toBe('previousSession')
  expect(shortcutAction({ key: 'k', ctrlKey: true })).toBeUndefined()
})

it('normalizes shifted brackets and zoom keys, preserves editor commands, IME and unrelated modifiers', async () => {
  const { shortcutAction } = await bindings('Windows')
  const key = (key, options = {}) => shortcutAction({ key, ctrlKey: true, ...options })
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
