// 文件预览或讲解区中选中文字 → 对话引用。引用记录来源（讲义页 / 某页讲解）与来源根节点内的
// 文字偏移，跳回原处时按偏移重建 Range；高亮用 CSS Custom Highlight API，不改动 DOM。

export const QUOTE_LABEL_LENGTH = 20
export const QUOTE_MAX_LENGTH = 600
export const QUOTE_HIGHLIGHT = 'deckrush-quote'
export const FLASH_HIGHLIGHT = 'deckrush-flash'

/**
 * @typedef {{ id: string, text: string, kind: 'page'|'explanation'|'answer', page: number,
 *   messageId?: string, start: number, length: number, layer?: 'translation' }} Quote
 *   `layer: 'translation'`：选自预览里的译文（「一键翻译」），不是课件原文。
 *   `kind: 'answer'`：选自对话栏里一条已完成的回答（messageId 是该回答，page 是它所针对的页）。
 */

const collapse = (text) => String(text || '').replace(/\s+/g, ' ').trim()

/** Single-line chip label: the first 20 characters, then an ellipsis. */
export function quoteLabel(text) {
  const chars = [...collapse(text)]
  return chars.length > QUOTE_LABEL_LENGTH ? `${chars.slice(0, QUOTE_LABEL_LENGTH).join('')}…` : chars.join('')
}

/** Model input for a question with quotes; the quotes precede the question. */
export function composeInput(text, quotes) {
  if (!quotes?.length) return text
  const source = quote => (quote.kind === 'explanation' ? '讲解' : quote.kind === 'answer' ? '之前的回答' : quote.layer === 'translation' ? '讲义译文' : '讲义原文')
  const parts = quotes.map((quote, index) => `【引用 ${index + 1} · ${quote.kind === 'answer' ? '' : `第 ${quote.page} 页`}${source(quote)}】\n${quote.text}`)
  return `${parts.join('\n\n')}\n\n【问题】\n${text}`
}

/** Plain, storable copy of a quote list (drops anything that is not part of the record). */
export function storedQuotes(quotes) {
  return (quotes ?? []).map(({ id, text, kind, page, messageId, start, length, layer }) => ({
    id, text, kind, page, start, length, ...(messageId ? { messageId } : {}), ...(layer === 'translation' ? { layer } : {}),
  }))
}

export const sameQuote = (a, b) => a.kind === b.kind && a.page === b.page && a.messageId === b.messageId
  && a.start === b.start && a.length === b.length && (a.layer ?? null) === (b.layer ?? null)
  && (a.layer !== 'translation' || a.text === b.text)

function elementOf(node) {
  return node?.nodeType === 1 ? node : node?.parentElement ?? null
}

/** Character offset of a DOM boundary point inside `root` (text nodes only, like Range#toString). */
export function offsetWithin(root, container, offset) {
  const range = root.ownerDocument.createRange()
  range.setStart(root, 0)
  range.setEnd(container, offset)
  return range.toString().length
}

/** Range covering `length` characters from `start` inside `root`, or null when the text is gone. */
export function rangeFromOffsets(root, start, length) {
  const document_ = root.ownerDocument
  const walker = document_.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */)
  const range = document_.createRange()
  const end = start + length
  let position = 0, started = false
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const size = node.data.length
    if (!started && start <= position + size) {
      range.setStart(node, Math.max(0, start - position))
      started = true
    }
    if (started && end <= position + size) {
      range.setEnd(node, Math.max(0, end - position))
      return range
    }
    position += size
  }
  return null
}

const BREAKS = new Set(['BR', 'P', 'DIV', 'LI', 'TR', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE', 'PRE', 'BLOCKQUOTE'])

/**
 * Visible text of a range. Unlike Range#toString it separates lines (pdf.js `<br>`) and
 * blocks (Word paragraphs, slide text boxes), so words at a line end do not run together.
 */
export function rangeText(range) {
  const ancestor = range.commonAncestorContainer
  if (ancestor.nodeType === 3) return ancestor.data.slice(range.startOffset, range.endOffset)
  const walker = ancestor.ownerDocument.createTreeWalker(ancestor, 1 | 4 /* SHOW_ELEMENT | SHOW_TEXT */)
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue
    if (node.nodeType === 1) {
      if (BREAKS.has(node.nodeName)) text += '\n'
      continue
    }
    const from = node === range.startContainer ? range.startOffset : 0
    const to = node === range.endContainer ? range.endOffset : node.data.length
    text += node.data.slice(from, to)
  }
  return text
}

// 译文随语言设置或重译而变化，校验时必须沿用选取时的分段、空白和长度规则。
const quotedText = range => collapse(rangeText(range)).slice(0, QUOTE_MAX_LENGTH)

/** Quote for the current selection when it starts inside a `[data-quote-root]` within `boundary`. */
export function quoteFromSelection(selection, boundary) {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  const root = elementOf(range.startContainer)?.closest?.('[data-quote-root]')
  if (!root || !boundary.contains(root)) return null
  const clipped = root.ownerDocument.createRange()
  clipped.setStart(range.startContainer, range.startOffset)
  if (root.contains(range.endContainer)) clipped.setEnd(range.endContainer, range.endOffset)
  else clipped.setEnd(root, root.childNodes.length)
  const raw = clipped.toString()
  const text = quotedText(clipped)
  if (!text) return null
  return {
    id: crypto.randomUUID(),
    text,
    kind: ['explanation', 'answer'].includes(root.dataset.quoteKind) ? root.dataset.quoteKind : 'page',
    page: Number(root.dataset.quotePage),
    ...(root.dataset.quoteMessage ? { messageId: root.dataset.quoteMessage } : {}),
    ...(root.dataset.quoteLayer === 'translation' ? { layer: 'translation' } : {}),
    start: offsetWithin(root, range.startContainer, range.startOffset),
    length: raw.length,
  }
}

export function quoteRootSelector(quote) {
  const layer = quote.layer === 'translation' ? '[data-quote-layer="translation"]' : ':not([data-quote-layer])'
  const base = `[data-quote-root][data-quote-kind="${quote.kind}"][data-quote-page="${quote.page}"]${layer}`
  return quote.kind !== 'page' && quote.messageId ? `${base}[data-quote-message="${quote.messageId}"]` : base
}

/** Live DOM range of a quote inside `boundary`, or null while its page / explanation is not rendered. */
export function resolveQuote(boundary, quote) {
  const root = boundary?.querySelector(quoteRootSelector(quote))
  const range = root ? rangeFromOffsets(root, quote.start, quote.length) : null
  if (range && quote.layer === 'translation' && quotedText(range) !== quote.text) return null
  return range
}

const highlightsSupported = () => typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight !== 'undefined'

/** `priority` orders overlapping highlights: the jump flash (1) paints over the quote colour (0). */
export function paintHighlight(name, ranges, priority = 0) {
  if (!highlightsSupported()) return
  const live = ranges.filter(Boolean)
  if (!live.length) {
    CSS.highlights.delete(name)
    return
  }
  const highlight = new Highlight(...live)
  highlight.priority = priority
  CSS.highlights.set(name, highlight)
}
