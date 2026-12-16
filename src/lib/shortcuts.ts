// Shared, platform-aware contract for recording, dispatch and validating local settings.
// Store only deviations from defaults. An empty string explicitly unbinds an action.
export type ShortcutOverrides = Record<string, string>;

export function shortcutGroups(mac: boolean) {
  return {
    workspace: [
      ['open', 'Mod+O', 'shortcuts.open'],
      ['newSession', 'Mod+N', 'nav.newSession'],
      ['search', 'Mod+K', 'nav.search'],
      ['nextSession', 'Ctrl+Tab', 'shortcuts.nextSession'],
      ['previousSession', 'Ctrl+Shift+Tab', 'shortcuts.previousSession'],
      ['sidebar', 'Mod+B', 'shortcuts.sidebar'],
      ['settings', 'Mod+,', 'nav.settings'],
    ],
    reading: [
      ['jump', 'Mod+G', 'shortcuts.jump'],
      ['pdfFind', 'Mod+F', 'pdfFind.open'],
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
  } as const;
}

export function defaultShortcuts(mac: boolean): ShortcutOverrides {
  return Object.fromEntries(Object.values(shortcutGroups(mac)).flat().map(([action, chord]) => [action, chord]));
}

// Keep standard editing commands and native window/menu accelerators available. Ctrl+Tab is
// deliberately literal on both platforms. Other primary modifiers mean Command (macOS) or Ctrl.
const reserved = [
  'Mod+A', 'Mod+C', 'Mod+V', 'Mod+X', 'Mod+Z', 'Mod+Y', 'Mod+Shift+Z', 'Mod+Shift+V',
  'Mod+W', 'Mod+Q', 'Mod+R', 'Mod+Shift+R', 'Mod+Shift+I', 'Mod+M', 'Alt+F4',
  'Alt+Tab', 'Alt+Shift+Tab', 'F5', 'F11', 'F12', 'Mod+F4', 'Mod+F5',
];
const chordPattern = /^(?:Mod\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9,./;='[\]\\`-]|Plus|Enter|PageUp|PageDown|Home|End|F(?:[1-9]|1[0-2]))$/;

export function isShortcut(action: string, chord: string, mac: boolean): boolean {
  if (!chord) return true;
  const input = action === 'send' || action === 'newline';
  if (chord === 'Ctrl+Tab' || chord === 'Ctrl+Shift+Tab') return !input;
  if (!chordPattern.test(chord) || reserved.includes(chord)) return false;
  if (mac && ['Mod+Shift+Q', 'Mod+H', 'Mod+Alt+H', 'Mod+Alt+I', 'Mod+Alt+Esc'].includes(chord)) return false;
  if (chord === 'Enter' || chord === 'Shift+Enter') return input;
  if (chord === 'Shift+Plus' || chord.endsWith('+Shift+Plus')) return false;
  if (chord.startsWith('Mod+') || chord.startsWith('Alt+') || /^(Shift\+)?F\d+$/.test(chord)) return true;
  return !input && ['/', 'Home', 'End', 'PageUp', 'PageDown'].includes(chord);
}

export function validOverrides(value: unknown, defaults: ShortcutOverrides, mac: boolean): value is ShortcutOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  if (!entries.length) return true;
  for (const [action, chord] of entries) {
    if (!Object.hasOwn(defaults, action) || typeof chord !== 'string' || !isShortcut(action, chord, mac)) return false;
  }
  const active = Object.values({ ...defaults, ...value }).filter(Boolean);
  return new Set(active).size === active.length;
}
