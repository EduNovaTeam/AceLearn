// PPT / Word / Markdown 的译文视图：把已渲染的课件 DOM 复制一份，在副本里逐段换成译文（沿用段落的字体、颜色、对齐与项目符号；
// 原件不动——讲解与提问用的页面文字、截图仍取自原件。副本的页面是独立的引用来源（data-quote-layer="translation"）。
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

/** 段落及其中各元素的字号按比例缩放（第一次缩放时记下原字号）。 */
function scaleFonts(paragraph, scale) {
  for (const element of [paragraph, ...paragraph.querySelectorAll('*')]) {
    if (!element.style) continue
    if (element.dataset.translationFont === undefined) {
      element.dataset.translationFont = String(parseFloat(getComputedStyle(element).fontSize) || 0)
    }
    const base = Number(element.dataset.translationFont)
    if (base) element.style.fontSize = `${base * scale}px`
  }
}

/** cloneNode 不复制画布内容（PPT 里的图表）：逐个画过去。 */
function copyCanvases(source, target) {
  const from = source.querySelectorAll('canvas')
  target.querySelectorAll('canvas').forEach((canvas, index) => {
    try { canvas.getContext('2d')?.drawImage(from[index], 0, 0) } catch { /* 没有内容的画布保持空白 */ }
  })
}

export class OfficeTranslation {
  /** @param {import('../documents/office.js').OfficeDocument} office */
  constructor(office) {
    this.office = office
    this.container = office.container.cloneNode(true)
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

  /** 把一页的译文排进副本：`texts[i]` 不是字符串的段落（块）保持原文。 */
  apply(pageNumber, texts) {
    if (this.protectedText) {
      this.translated.set(pageNumber, this.protectedText.apply(pageNumber, texts))
      if (this.container.isConnected) this.fit(pageNumber)
      return
    }
    const indexes = new Set()
    this.paragraphs(pageNumber).forEach(({ target }, index) => {
      if (typeof texts[index] !== 'string') return
      replaceParagraph(target, texts[index])
      indexes.add(index)
    })
    this.translated.set(pageNumber, indexes)
    if (this.container.isConnected) this.fit(pageNumber)
  }

  /** 译文段落比原文高时缩小字号；副本需要已挂在页面上（要用排版结果）。 */
  fit(pageNumber) {
    const indexes = this.translated.get(pageNumber)
    if (!indexes?.size) return
    // Markdown 的节随内容自然增高；整节按原文高度收缩一次，译文列不会因为变高而与下一节错位。
    if (this.markdown) {
      const source = this.office.page(pageNumber), target = this.pages[pageNumber - 1]
      if (!source || !target) return
      shrinkToFit({ measure: () => target.offsetHeight, limit: source.offsetHeight, apply: scale => scaleFonts(target, scale) })
      return
    }
    if (this.protectedText) {
      const roots = new Map(this.protectedText.blocks(pageNumber).map(item => [item.root, item.targetRoot]))
      for (const [source, target] of roots) {
        shrinkToFit({ measure: () => target.offsetHeight, limit: source.offsetHeight, apply: scale => scaleFonts(target, scale) })
      }
      return
    }
    this.paragraphs(pageNumber).forEach(({ source, target }, index) => {
      if (!indexes.has(index)) return
      shrinkToFit({ measure: () => target.offsetHeight, limit: source.offsetHeight, apply: scale => scaleFonts(target, scale) })
    })
  }

  fitAll() {
    for (const pageNumber of this.translated.keys()) this.fit(pageNumber)
  }

  destroy() {
    this.container.remove()
    this.translated.clear()
  }
}
