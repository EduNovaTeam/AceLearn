// The server only speaks Chinese error copy; an English UI translates the
// known messages at the API boundary. Exact matches use EXACT, messages with
// variables use PATTERNS, anything unknown is shown as-is.
import { locale } from '@/i18n/Index.js'
import { EXACT, PATTERNS } from './ServerTextCatalog.js'

export function localizeServerText(text) {
  if (typeof text !== 'string' || locale.value !== 'en') return text
  const trimmed = text.trim()
  if (Object.prototype.hasOwnProperty.call(EXACT, trimmed)) return EXACT[trimmed]
  for (const [pattern, render] of PATTERNS) {
    const match = pattern.exec(trimmed)
    if (match) return render(...match.slice(1))
  }
  return text
}
