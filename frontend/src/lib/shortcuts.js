// One source for matching keys, displaying the guide and annotating hover hints.
// File open and composer editing stay with Electron and the input, respectively.
const mac = /^mac/i.test(navigator.userAgentData?.platform || navigator.platform)
export const shortcutGroups = {
  workspace: [
    ['open', 'Mod+O', 'shortcuts.open'],
    ['newSession', 'Mod+N', 'nav.newSession'],
    ['search', 'Mod+K', 'nav.search'],
    ['nextSession', 'Ctrl+Tab', 'shortcuts.nextSession'],
    ['previousSession', 'Ctrl+Shift+Tab', 'shortcuts.previousSession'],
    ['sidebar', 'Mod+B', 'shortcuts.sidebar'],
    ['settings', 'Mod+,', 'nav.settings'],
    ['help', 'Mod+/', 'shortcuts.title'],
  ],
  reading: [
    ['jump', 'Mod+G', 'shortcuts.jump'],
    ['previousPage', 'PageUp', 'shortcuts.previousPage'],
    ['nextPage', 'PageDown', 'shortcuts.nextPage'],
    ['firstPage', 'Home', 'shortcuts.firstPage'],
    ['lastPage', 'End', 'shortcuts.lastPage'],
    ['zoomIn', 'Mod+Plus', 'shortcuts.zoomIn'],
    ['zoomOut', 'Mod+-', 'shortcuts.zoomOut'],
    ['fit', 'Mod+0', 'shortcuts.fit'],
  ],
  learning: [
    ['explanationPanel', 'Mod+[', 'shortcuts.explanationPanel'],
    ['chatPanel', 'Mod+]', 'shortcuts.chatPanel'],
    ['directory', 'Mod+Shift+G', 'shortcuts.directory'],
    ['explain', 'Mod+E', 'shortcuts.explain'],
    ['translate', 'Mod+Shift+T', 'shortcuts.translate'],
    // Command+Shift+Q is reserved for macOS logout.
    ['quote', mac ? 'Mod+Shift+U' : 'Mod+Shift+Q', 'shortcuts.quote'],
    ['capture', 'Mod+Shift+S', 'shortcuts.capture'],
  ],
  chat: [
    ['newChat', 'Mod+T', 'chat.newConversation'],
    ['previousChat', 'Mod+Shift+[', 'shortcuts.previousChat'],
    ['nextChat', 'Mod+Shift+]', 'shortcuts.nextChat'],
    ['focus', '/', 'shortcuts.focus'],
    ['send', 'Enter', 'chat.send'],
    ['newline', 'Shift+Enter', 'shortcuts.newline'],
    ['stop', 'Mod+.', 'chat.stop'],
    ['bottom', 'Mod+End', 'chat.jumpToBottom'],
  ],
}

const commands = new Map()
export const shortcutLabels = {}
for (const group of Object.values(shortcutGroups)) {
  for (const [action, chord] of group) {
    commands.set(chord, action)
    shortcutLabels[action] = chord.replace('Mod', mac ? '⌘' : 'Ctrl').split('+').join(' + ').replace('Plus', '+')
  }
}

export function shortcutAction(event) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey) return
  const mod = mac ? event.metaKey : event.ctrlKey
  if (event.key === 'Tab' && event.ctrlKey && !event.metaKey) return commands.get(event.shiftKey ? 'Ctrl+Shift+Tab' : 'Ctrl+Tab')
  if (mac ? event.ctrlKey : event.metaKey) return
  let key = event.key
  if (!mod && key !== '/' && key !== 'PageUp' && key !== 'PageDown' && key !== 'Home' && key !== 'End') return
  if (key === '+' || key === '=') key = 'Plus'
  else if (key === '{') key = '['
  else if (key === '}') key = ']'
  else if (key.length === 1) key = key.toUpperCase()
  const chord = (mod ? 'Mod+' : '') + (event.shiftKey && key !== 'Plus' ? 'Shift+' : '') + key
  const action = commands.get(chord)
  if (!action) return
  // Leave text insertion, selection and cursor movement to the active editor.
  if (!mod || action === 'bottom') {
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
