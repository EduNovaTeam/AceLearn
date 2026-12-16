// PPT / Word / Markdown 的译文视图：把已渲染的课件 DOM 复制一份，在副本里逐段换成译文（沿用段落的字体、颜色、对齐与项目符号；
// 原件内容不动——讲解与提问用的页面文字、截图仍取自原件。副本的页面是独立的引用来源（data-quote-layer="translation"）。
import { shrinkToFit } from './fit.js'
import { MarkdownTranslation } from './markdown.js'
import { themeOfficePages } from '../documents/office-theme.js'

/** pptx-preview 把项目符号 / 编号渲染成段落开头单独的 span（右边距 10px，没有 word-break），翻译时保留它。 */
function markerOf(paragraph) {
  const first = paragraph.firstElementChild
  return first?.style && first.style.marginRight === '10px' && !first.style.wordBreak ? first : null
}

function textNodes(paragraph) {
  const marker = markerOf(paragraph)
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, 4 /* NodeFilter.SHOW_TEXT */)
  const nodes = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!marker?.contains(node)) nodes.push(node)
  return nodes
}

/** 段落原文（不含项目符号），空白折叠。 */
export function paragraphText(paragraph) {
  return textNodes(paragraph).map(node => node.data).join('').replace(/\s+/g, ' ').trim()
}

/** 整段译文放进第一个有文字的文本节点（沿用它所在 span 的样式），其余文本节点清空。 */
export function replaceParagraph(paragraph, text) {
  let placed = false
  for (const node of textNodes(paragraph)) {
    if (!placed && node.data.trim()) {
      node.data = text
      placed = true
    } else {
      node.data = ''
    }
  }
}

/** Only override fonts when necessary. Capture the original declaration (including inheritance and !important)
 * separately from its measured size, so restoring it never freezes a relative font or resets the current theme. */
function fitText(source, target, markdown, overrides) {
  // Markdown alignment adds padding to the shorter column; fit against its natural content box only.
  const height = markdown ? element => parseFloat(getComputedStyle(element).height) : element => element.offsetHeight
  const limit = height(source)
  if (!(limit > 0) || height(target) <= limit + 1) return
  const start = overrides.length
  // Markdown descendants follow the section's relative typography. Office runs can each have a fixed font size.
  for (const element of markdown ? [target] : [target, ...target.querySelectorAll('*')]) {
    if (!element.style) continue
    const size = parseFloat(getComputedStyle(element).fontSize)
    if (size > 0) overrides.push({ element, size, original: element.style.fontSize, priority: element.style.getPropertyPriority('font-size') })
  }
  shrinkToFit({
    measure: () => height(target), limit,
    apply(scale) {
      if (scale === 1) return
      for (let i = start; i < overrides.length; i++) {
        const { element, size, priority } = overrides[i]
        element.style.setProperty('font-size', `${size * scale}px`, priority)
      }
    },
  })
}

/** cloneNode 不复制画布内容（PPT 里的图表）：逐个画过去。 */
function copyCanvases(source, target) {
  const from = source.querySelectorAll('canvas')
  target.querySelectorAll('canvas').forEach((canvas, index) => {
    try { canvas.getContext('2d')?.drawImage(from[index], 0, 0) } catch { /* 没有内容的画布保持空白 */ }
  })
}

/** Keep each Markdown row as tall as its taller side (including late fonts, images and expanded callouts).
 * Only pad the shorter side: observing the natural content box excludes this padding, so rows can also shrink. */
function alignSections(sources, copies) {
  const rows = new Map()
  const pending = new Set()
  let frame = null
  const observer = new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      const row = rows.get(target)
      if (target === row.source) row.originalHeight = contentRect.height
      else row.copyHeight = contentRect.height
      pending.add(row)
    }
    if (frame !== null) return
    // The source frame observes border boxes for focus and hit testing. Write outside the observer delivery loop.
    frame = requestAnimationFrame(() => {
      frame = null
      for (const { source, copy, originalHeight, copyHeight } of pending) {
        const extra = copyHeight - originalHeight
        source.style.paddingBottom = extra > 0 ? `${extra}px` : ''
        copy.style.paddingBottom = extra < 0 ? `${-extra}px` : ''
      }
      pending.clear()
    })
  })
  sources.forEach((source, index) => {
    const copy = copies[index]
    const row = { source, copy, originalHeight: 0, copyHeight: 0 }
    rows.set(source, row)
    rows.set(copy, row)
    observer.observe(source)
    observer.observe(copy)
  })
  return () => {
    observer.disconnect()
    if (frame !== null) cancelAnimationFrame(frame)
    for (const section of rows.keys()) section.style.paddingBottom = ''
  }
}

export class OfficeTranslation {
  /** @param {import('../documents/office.js').OfficeDocument | import('../documents/markdown.js').MarkdownDocument} office */
  constructor(office) {
    this.office = office
    this.container = office.kind === 'md' ? office.cloneForTranslation() : office.container.cloneNode(true)
    this.stopAligning = null
    this.container.classList.add('office-translation')
    this.container.style.transform = ''
    copyCanvases(office.container, this.container)
    this.pages = office.pagesOf(this.container)
    this.pages.forEach((page, index) => {
      Object.assign(page.dataset, { quoteRoot: '', quoteKind: 'page', quotePage: String(index + 1), quoteLayer: 'translation' })
    })
    /** Markdown 以标题划节，块级结构比 PPT / Word 的段落多：标题、列表、表格、引用等按自己的规则取文字。 */
    this.markdown = office.kind === 'md' ? new MarkdownTranslation(office, this.pages) : null
    this.protectedText = this.markdown ?? (office.container.querySelector('math, .katex, .MathJax, mjx-container') ? new MarkdownTranslation(office, this.pages) : null)
    /** 页码 → 已换成译文的段落下标；挂到页面上之后按原文高度缩小字号。 */
    this.translated = new Map()
    this.fontOverrides = new Map()
    this.themeRun = 0
  }

  /**
   * 副本按配色换色（null 还原）。副本复制的是原件当时的样子，可能带着别的配色：每一页都先按记录还原再换，
   * 所以副本要已经挂在页面上（要读计算样式）。
   */
  async setTheme(palette) {
    // Markdown 始终按主题的页面 / 文字色绘制（office.css 的 --nw-* 变量随主题走），不需要逐元素换色。
    if (this.markdown) return
    const run = ++this.themeRun
    await themeOfficePages(this.pages, palette, () => run === this.themeRun)
  }

  /** 一页的段落：原件里的（取原文、量高度）与副本里同一位置的（放译文）。 */
  paragraphs(pageNumber) {
    const source = this.office.page(pageNumber), target = this.pages[pageNumber - 1]
    if (!source || !target) return []
    const targets = target.querySelectorAll('p')
    return [...source.querySelectorAll('p')].map((paragraph, index) => ({ source: paragraph, target: targets[index] }))
      .filter(item => item.target)
  }

  /** 一页各段（Markdown 为各块）的原文；下标与 apply 的 texts 对应。 */
  texts(pageNumber, options) {
    if (this.protectedText) return this.protectedText.texts(pageNumber, options)
    return this.paragraphs(pageNumber).map(({ source }) => paragraphText(source))
  }

  /** null leaves a pending block alone. Only an explicit unchanged result may revert a prior translation. */
  apply(pageNumber, texts, { restore } = {}) {
    const indexes = this.translated.get(pageNumber) ?? new Set()
    if (this.protectedText) {
      this.protectedText.apply(pageNumber, texts, indexes, restore)
    } else {
      this.paragraphs(pageNumber).forEach(({ source, target }, index) => {
        if (typeof texts[index] === 'string') {
          replaceParagraph(target, texts[index])
          indexes.add(index)
        } else if (indexes.has(index) && restore?.(index)) {
          const original = textNodes(source)
          textNodes(target).forEach((node, i) => { node.data = original[i].data })
          indexes.delete(index)
        }
      })
    }
    if (indexes.size) this.translated.set(pageNumber, indexes)
    else this.translated.delete(pageNumber)
    this.fit(pageNumber)
  }

  /** Refit from the original sizes after each update, including when the last translation was reverted. */
  fit(pageNumber) {
    const overrides = this.fontOverrides.get(pageNumber) ?? []
    for (const { element, original, priority } of overrides) element.style.setProperty('font-size', original, priority)
    overrides.length = 0
    this.fontOverrides.delete(pageNumber)
    const indexes = this.translated.get(pageNumber)
    if (!indexes || !this.container.isConnected) return
    if (this.markdown) {
      fitText(this.office.page(pageNumber), this.pages[pageNumber - 1], true, overrides)
    } else if (this.protectedText) {
      const roots = new Set()
      this.protectedText.blocks(pageNumber).forEach(({ root, targetRoot }, index) => {
        if (!indexes.has(index) || roots.has(targetRoot)) return
        roots.add(targetRoot)
        fitText(root, targetRoot, false, overrides)
      })
    } else {
      this.paragraphs(pageNumber).forEach(({ source, target }, index) => {
        if (indexes.has(index)) fitText(source, target, false, overrides)
      })
    }
    if (overrides.length) this.fontOverrides.set(pageNumber, overrides)
  }

  attach(frame) {
    this.container.style.transform = 'scale(var(--office-scale))'
    frame.append(this.container)
    for (const pageNumber of this.translated.keys()) this.fit(pageNumber)
    if (this.markdown) this.stopAligning = alignSections(this.office.pages, this.pages)
  }

  detach() {
    this.stopAligning?.()
    this.stopAligning = null
    this.container.remove()
  }

  destroy() {
    this.detach()
    this.translated.clear()
    this.fontOverrides.clear()
  }
}
