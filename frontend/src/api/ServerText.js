// The server only speaks Chinese error copy; an English UI translates the
// known messages at the API boundary. Exact matches use EXACT, messages with
// variables use PATTERNS, anything unknown is shown as-is.
import { locale } from '@/i18n/Index.js'
import { englishServerText } from './ServerTextCatalog.js'

export function localizeServerText(text) {
  return typeof text === 'string' && locale.value === 'en' ? englishServerText(text) : text
}
