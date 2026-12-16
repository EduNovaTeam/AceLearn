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

// Office and Markdown are already live DOM, including split runs, links and highlighted code.
// Omit non-content subtrees, not their neighbours. Index the actual nodes alongside the text
// so a hidden formula copy or control cannot shift the subsequent highlight offsets.
const skipContent = 'style, script, noscript, template, button, input, select, textarea, canvas, iframe, audio, video, [hidden], '
  + '.katex-mathml, .md-diagram[data-state="rendered"] .md-diagram-source, svg defs, svg title, svg desc'
const blocks = new Set(['P', 'BR', 'DIV', 'LI', 'TR', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE', 'PRE', 'BLOCKQUOTE', 'SUMMARY'])

function searchDom(root, pattern) {
  let text = '', boundary = false
  const nodes = [], spaces = []
  function visit(element) {
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (!child.length) continue
        if (boundary && text && !/\s/.test(text.at(-1)) && !/^\s/.test(child.data)) {
          spaces.push(text.length)
          text += ' '
        }
        text += child.data
        nodes.push(child)
        boundary = false
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.matches(skipContent) || child.style?.display === 'none' || child.style?.visibility === 'hidden') continue
        const block = blocks.has(child.nodeName)
        if (block) boundary = true
        visit(child)
        if (block) boundary = true
      }
    }
  }
  visit(root)
  const hasText = /\S/.test(text)
  const hits = hasText ? offsets({ text, spaces }, pattern) : []
  let i = 0
  return { hasText, failed: false, hits, ranges: hits.length ? matchRanges(root, hits, () => nodes[i++]) : [] }
}

/** Start at the focused page and wrap once. PDF extraction is expensive: cache text, never
 * page objects, and share a single in-flight read. For other formats use only the original
 * rendered roots, not the translation or a second parsing of the file. */
export function createDocumentSearch({ pdf, office }) {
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
    const roots = office?.pages
    const count = roots?.length ?? pdf.numPages
    let lastYield = performance.now()
    for (let i = 0; i < count; i++) {
      if (signal.aborted) return
      const page = (first - 1 + i) % count + 1
      if (roots) {
        yield { page, ...searchDom(roots[page - 1], pattern) }
      } else {
        if (!pages.has(page)) {
          if (pending) await pending
          if (signal.aborted) return
          if (!pages.has(page)) await (pending = load(page))
          if (signal.aborted) return
        }
        const entry = pages.get(page)
        yield { page, failed: !entry, hasText: !!entry?.hasText, hits: entry?.hasText ? offsets(entry, pattern) : [] }
      }
      // Yield to keyboard input even when no asynchronous PDF read was necessary.
      if (performance.now() - lastYield > 12) {
        await new Promise(resolve => setTimeout(resolve, 0))
        lastYield = performance.now()
      }
    }
  }
}

/** Resolve sorted UTF-16 start/end pairs in a single pass. PDF.js may have rendered only
 * a prefix of the text layer; Office supplies the same nodes used for indexing. */
export function pdfMatchRanges(layer, hits) {
  const walker = layer.ownerDocument.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  return matchRanges(layer, hits, () => walker.nextNode())
}

function matchRanges(layer, hits, nextNode) {
  const doc = layer.ownerDocument
  const ranges = []
  let node = nextNode(), base = 0
  function seek(offset) {
    while (node && base + node.length < offset) {
      base += node.length
      node = nextNode()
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
