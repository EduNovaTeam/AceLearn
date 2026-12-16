// PDF.js renders each non-empty `str` as a text node, and `hasEOL` as a <br>.
// Keep line boundaries searchable without counting them in DOM text offsets.
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\s]/u
function indexPage(items) {
  let text = '', previous = '', lineBreak = false
  const spaces = []
  for (const { str, hasEOL } of items) {
    if (str) {
      if (lineBreak && previous && !unspaced.test(previous.at(-1)) && !unspaced.test(str[0])) {
        spaces.push(text.length)
        text += ' '
      }
      text += str
      previous = str
      lineBreak = false
    }
    if (hasEOL) lineBreak = true
  }
  return { text, spaces, hasText: /\S/.test(text) }
}

function offsets({ text, spaces }, pattern) {
  const hits = []
  let skipped = 0
  for (const match of text.matchAll(pattern)) {
    const start = match.index, end = start + match[0].length
    while (spaces[skipped] < start) skipped++
    hits.push(start - skipped)
    while (spaces[skipped] < end) skipped++
    hits.push(end - skipped)
  }
  return hits
}

/** One index per open PDF. Read from the focused page, wrapping once; even a replacement
 * query waits for the single outstanding extraction. Never retain PDF page objects here. */
export function createPdfSearch(pdf) {
  const pages = new Map()
  let pending
  async function load(page) {
    let content
    try {
      const source = await pdf.getPage(page)
      content = await source.getTextContent()
    } catch {
      // Report unreadable pages separately from scans with no text. A later search may retry.
      return
    }
    pages.set(page, indexPage(content.items))
  }
  return async function* search(query, first, signal) {
    if (!query.trim()) return
    const words = query.trim().split(/\s+/).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const pattern = new RegExp(words.join('\\s+'), 'giu')
    let lastYield = performance.now()
    for (let i = 0; i < pdf.numPages; i++) {
      if (signal.aborted) return
      const page = (first - 1 + i) % pdf.numPages + 1
      if (!pages.has(page)) {
        if (pending) await pending
        if (signal.aborted) return
        if (!pages.has(page)) await (pending = load(page))
        if (signal.aborted) return
      }
      const entry = pages.get(page)
      yield { page, failed: !entry, hasText: !!entry?.hasText, hits: entry?.hasText ? offsets(entry, pattern) : [] }
      // Cached pages don't otherwise yield to keyboard input on long documents.
      if (performance.now() - lastYield > 12) {
        await new Promise(resolve => setTimeout(resolve, 0))
        lastYield = performance.now()
      }
    }
  }
}

/** Resolve sorted UTF-16 start/end pairs in one pass over the live PDF.js text layer.
 * A partially rendered page may have only a prefix of its text nodes so far. */
export function pdfMatchRanges(layer, hits) {
  const doc = layer.ownerDocument
  const walker = doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  const ranges = []
  let node = walker.nextNode(), base = 0
  function seek(offset) {
    while (node && base + node.length < offset) {
      base += node.length
      node = walker.nextNode()
    }
    return node
  }
  for (let i = 0; i < hits.length; i += 2) {
    const start = hits[i], end = hits[i + 1]
    if (!seek(start + 1)) break
    const range = doc.createRange()
    range.setStart(node, start - base)
    if (!seek(end)) break
    range.setEnd(node, end - base)
    ranges.push(range)
  }
  return ranges
}
