import { defaultShortcuts, isShortcut, shortcutGroups as groups } from '../../../src/lib/shortcuts'

const mac = /^mac/i.test(navigator.userAgentData?.platform || navigator.platform)
export const shortcutGroups = groups(mac)
export const defaults = defaultShortcuts(mac)
export const shortcutNames = Object.fromEntries(Object.values(shortcutGroups).flat().map(([action, , label]) => [action, label]))

export function shortcutLabel(chord) {
  return chord.replace('Mod', mac ? '⌘' : 'Ctrl').split('+').join(' + ').replace('Plus', '+')
}

export function resolveShortcuts(overrides) {
  const chords = { ...defaults, ...overrides }
  const commands = new Map()
  const labels = {}
  for (const [action, chord] of Object.entries(chords)) {
    if (!chord) continue
    labels[action] = shortcutLabel(chord)
    commands.set(chord, action)
  }
  return { commands, labels, chords }
}

// Use the same canonical chord for recording and playback. Shift changes the printed glyph
// of punctuation on US keyboards; non-Latin layouts still have a stable physical letter code.
const punctuation = { BracketLeft: '[', BracketRight: ']', Slash: '/', Backslash: '\\', Comma: ',', Period: '.',
  Semicolon: ';', Quote: "'", Backquote: '`', Minus: '-', Equal: 'Plus' }
function eventChord(event) {
  if (event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return
  if (event.key === 'Tab' && event.ctrlKey && !event.metaKey && !event.altKey) return event.shiftKey ? 'Ctrl+Shift+Tab' : 'Ctrl+Tab'
  if (mac ? event.ctrlKey : event.metaKey) return
  let key = event.key
  if (!key || ['Control', 'Meta', 'Shift', 'Alt'].includes(key)) return
  if (key === '+' || key === '=') key = 'Plus'
  else if (key === '{') key = '['
  else if (key === '}') key = ']'
  else if (key.length === 1) {
    if (/^[a-z]$/i.test(key)) key = key.toUpperCase()
    else if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3)
    else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5)
    else key = punctuation[event.code] || key
  }
  const primary = mac ? event.metaKey : event.ctrlKey
  return (primary ? 'Mod+' : '') + (event.altKey ? 'Alt+' : '') + (event.shiftKey && key !== 'Plus' ? 'Shift+' : '') + key
}

export function recordedShortcut(event, action) {
  const chord = eventChord(event)
  return chord && isShortcut(action, chord, mac) ? chord : null
}

export function shortcutAction(event, bindings) {
  if (event.defaultPrevented) return
  const chord = eventChord(event)
  const action = bindings.commands.get(chord)
  if (!action) return
  if (action === 'send' || action === 'newline') return action
  // Never turn text entry or cursor movement in a draft into a reader command.
  if ((!event.metaKey && !event.ctrlKey && !event.altKey && !/^F\d+$/.test(event.key)) || /(?:^|\+)(Home|End|PageUp|PageDown)$/.test(chord)) {
    const editor = event.target?.closest?.('input, textarea, select, [role="textbox"]')
    if (event.target?.isContentEditable || (editor && !(action === 'bottom' && editor.value === '' && editor.closest('.composer')))) return
  }
  return action
}

/** Cycle in displayed order. From the upload screen there is no current tab. */
export function adjacentTab(tabs, activeId, step) {
  if (!tabs.length) return
  const index = tabs.findIndex(tab => tab.id === activeId)
  if (index < 0) return step > 0 ? tabs[0] : tabs.at(-1)
  return tabs[(index + step + tabs.length) % tabs.length]
}