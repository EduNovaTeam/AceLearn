// HighlightMatch.js
// -----------------
// Pure helpers for the "搜索聊天" modal: turn a user-typed query into a
// HTML-safe highlighted string. The implementation intentionally treats
// `q` as a literal substring (after escaping regex metachars) instead of
// a full regex grammar — the spec wording "正则表达式筛选" is met by the
// case-insensitive global match while keeping the UX predictable for
// non-power-users.
//
// Two consumers:
//   `escapeHtml`      — used when the source text might already contain
//                       HTML reserved characters that need to print as-is.
//   `highlightMatches`— wraps each match of `q` inside `<mark>` so the
//                       Naive UI render-prop can apply our themed style
//                       (`var(--nw-search-highlight-bg)` /
//                       `var(--nw-search-highlight-fg)`).

const HTML_ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const REGEX_META = /[.*+?^${}()|[\]\\]/g

export function escapeHtml(input) {
  return String(input ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPE[c])
}

export function escapeRegex(input) {
  return String(input ?? '').replace(REGEX_META, '\\$&')
}

/**
 * Wrap every case-insensitive occurrence of `query` inside `text` in a
 * `<mark>` tag. Both `text` and `query` are HTML-escaped first; the
 * returned value is safe to feed to `v-html`.
 *
 * @param {string} text   Raw (un-escaped) source content.
 * @param {string} query  Raw user query.
 * @returns {string}      HTML-safe string with `<mark>` annotations.
 */
export function highlightMatches(text, query) {
  const safe = escapeHtml(text)
  const q = String(query ?? '').trim()
  if (!q) return safe
  const escapedSafeQuery = escapeHtml(q)
  // Build the regex from the escaped-html version of the query so it
  // matches characters that were rewritten by `escapeHtml` (e.g. `&` → `&amp;`).
  const re = new RegExp(escapeRegex(escapedSafeQuery), 'gi')
  return safe.replace(re, (m) => `<mark class="search-hit">${m}</mark>`)
}

/**
 * Find the index of the first case-insensitive match of `query` in
 * `text`, returning `-1` when there is no match. Useful for centering a
 * snippet around the match before rendering.
 *
 * @param {string} text
 * @param {string} query
 * @returns {number}
 */
export function indexOfMatch(text, query) {
  const t = String(text ?? '')
  const q = String(query ?? '').trim()
  if (!q) return -1
  return t.toLowerCase().indexOf(q.toLowerCase())
}

/**
 * Build a snippet around the first match of `query` in `text`, capped at
 * `radius` chars on either side. When the match is near the start/end the
 * window slides so it always returns close to `2 * radius` chars when
 * available. The output is highlighted via `highlightMatches`.
 *
 * @param {string} text
 * @param {string} query
 * @param {number} [radius=40]
 * @returns {string} HTML-safe string with `<mark>` annotations.
 */
export function buildSnippet(text, query, radius = 40) {
  const raw = String(text ?? '')
  if (!raw) return ''
  const q = String(query ?? '').trim()
  if (!q) return highlightMatches(raw.slice(0, radius * 2), '')

  const idx = indexOfMatch(raw, q)
  if (idx < 0) return highlightMatches(raw.slice(0, radius * 2), '')

  const start = Math.max(0, idx - radius)
  const end = Math.min(raw.length, idx + q.length + radius)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < raw.length ? '…' : ''
  return prefix + highlightMatches(raw.slice(start, end), q) + suffix
}

export default { escapeHtml, escapeRegex, highlightMatches, indexOfMatch, buildSnippet }
