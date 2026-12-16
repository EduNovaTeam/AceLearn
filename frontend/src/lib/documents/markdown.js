// Markdown 课件：不分页，按标题划分。整篇用 markdown-it（与对话同一套语法，原始 HTML 原样渲染、不过滤）渲染一次，
// 每个顶层标题开始一个「节」（section.md-unit），第一个标题之前有内容时单独成一节；节在文件预览、聚焦、讲解与引用里
// 相当于其它课件的「页」，页码 = 节在全文中的序号（与设置里的标题层级无关，改层级不影响已有讲解的归属）。
// 聚焦与讲解按「设置 → 阅读」的标题层级 N：落在更深标题里的位置归到它最近的、层级不超过 N 的上级标题（focusUnit），
// 从该标题到下一个层级不超过 N 的标题之前是一个讲解单位（unitEnd）；提问时发送当前标题、它自己的内容与全部下层标题
// （不含内容）。送给模型的是 Markdown 原文（公式、表格不失真），不附截图。
// 语法在对话那套之上加了笔记软件常见的写法（lib/markdown/document-syntax.js）与 mermaid 图表（lib/markdown/diagrams.js）；
// 代码块按 highlight.js 的全部语言着色。相对路径的图片、音频、视频由本地服务从课件所在目录读取。
import { watch } from 'vue'
import hljs from 'highlight.js'
import { t } from '@/i18n/Index.js'
import { useThemeRuntime } from '@/theme/ThemeRuntime.js'
import { createMarkdown } from '../markdown/renderer.js'
import { ANCHOR_PREFIX, slugify, useDocumentSyntax } from '../markdown/document-syntax.js'
import { diagramBlocks, renderDiagrams } from '../markdown/diagrams.js'
import './office.css'

/** Code blocks of the courseware keep their copy button (the chat renderer handles it the same way). */
async function copyCode(event) {
  const button = event.target.closest?.('.code-copy-btn')
  const code = button?.closest('.code-block')?.querySelector('pre code')?.textContent ?? ''
  if (!code) return
  try { await navigator.clipboard.writeText(code) } catch { return }
  button.classList.add('copied')
  setTimeout(() => button.classList.remove('copied'), 1400)
}

/** The heading (or footnote, or raw-HTML id / name) a `#fragment` link points at. */
function anchorTarget(container, fragment) {
  let id = fragment
  try { id = decodeURIComponent(fragment) } catch { /* keep it as written */ }
  if (!id) return null
  const named = [...container.querySelectorAll('[id], a[name]')]
  return named.find(element => element.id === ANCHOR_PREFIX + id)
    ?? named.find(element => element.id === id || element.getAttribute('name') === id)
    ?? named.find(element => element.id === ANCHOR_PREFIX + slugify(id))
    ?? null
}

/**
 * Links inside the courseware: `#anchors` scroll the preview (DocumentPreview listens for `deckrush-anchor`), links to
 * local files stay inert (following them would replace the app page); web links open in the system browser.
 */
function onDocumentClick(event) {
  const container = event.currentTarget
  const link = event.target.closest?.('a[href]')
  if (!link || !container.contains(link)) {
    void copyCode(event)
    return
  }
  const href = link.getAttribute('href')
  if (href.startsWith('#')) {
    event.preventDefault()
    const target = anchorTarget(container, href.slice(1))
    if (target) container.dispatchEvent(new CustomEvent('deckrush-anchor', { bubbles: true, detail: { target } }))
  } else if (link.hasAttribute('data-md-local')) {
    event.preventDefault()
  }
}

const md = useDocumentSyntax(createMarkdown({ breaks: false, highlighter: hljs }), { highlighter: hljs })
const theme = useThemeRuntime()
/** 预览里 Markdown 正文的自然宽度（CSS 像素，常见的阅读宽度），缩放 100% 时铺满预览区。 */
const NATURAL_WIDTH = 640
const HOST_ID = 'deckrush-markdown-host'
const TEXT_LIMIT = 50000
const NEARBY_TEXT_LIMIT = 8000
/** 服务端只接受当前页上下 20 页内的临近页。 */
const NEARBY_WINDOW = 20

/**
 * @typedef {{ level: number, title: string, start: number, end: number }} MarkdownUnit
 *   level 0 = 第一个标题之前的内容；start / end 为源文件的行区间 [start, end)。
 */

function offscreenHost() {
  let host = document.getElementById(HOST_ID)
  if (!host) {
    host = document.createElement('div')
    host.id = HOST_ID
    host.setAttribute('aria-hidden', 'true')
    Object.assign(host.style, { position: 'fixed', left: '-100000px', top: '0', opacity: '0', pointerEvents: 'none', zIndex: '-1' })
    document.body.append(host)
  }
  return host
}

function inlineText(token) {
  const parts = (token?.children ?? []).filter(child => child.type === 'text' || child.type === 'code_inline' || child.type === 'math_inline')
  return (parts.length ? parts.map(child => child.content).join('') : token?.content ?? '').trim()
}

/** 相对路径的图片 / 音视频（相对 Markdown 文件所在目录），由本地服务按会话读取。 */
function isRelative(src) {
  return !!src && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(src)
}

/** Media that loads from the Markdown file's folder: [element, attribute, dataset key]. */
const LOCAL_MEDIA = [
  ['img', 'src', 'mdSrc'], ['video', 'src', 'mdSrc'], ['audio', 'src', 'mdSrc'], ['source', 'src', 'mdSrc'],
  ['video', 'poster', 'mdPoster'],
]

/**
 * 解析源文件：节列表与渲染好的 HTML（顶层标题带 data-md-unit）。
 * @returns {{ units: MarkdownUnit[], html: string, lines: string[] }}
 */
export function parseMarkdown(source) {
  const text = String(source).replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  const env = {}
  const tokens = md.parse(text, env)
  const headings = []
  tokens.forEach((token, index) => {
    if (token.type === 'heading_open' && token.level === 0 && token.map) headings.push({ token, title: inlineText(tokens[index + 1]) })
  })
  const units = []
  const firstLine = headings[0]?.token.map[0] ?? lines.length
  if (lines.slice(0, firstLine).some(line => line.trim())) units.push({ level: 0, title: '', start: 0, end: firstLine })
  headings.forEach(({ token, title }, index) => {
    token.attrSet('data-md-unit', String(units.length))
    units.push({
      level: Number(token.tag.slice(1)), title, start: token.map[0], end: headings[index + 1]?.token.map[0] ?? lines.length,
    })
  })
  return { units, html: md.renderer.render(tokens, md.options, env), lines }
}

export class MarkdownDocument {
  constructor(container, units, lines) {
    this.kind = 'md'
    this.container = container
    this.units = units
    this.lines = lines
    this.host = container.parentElement
    /** 图表的绘制轮次：主题又变或文档关闭时，进行中的一轮停下。 */
    this.diagramRun = 0
    this.stopTheme = null
  }

  /** @param {Blob} blob */
  static async render(blob) {
    let source
    try {
      source = new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer())
    } catch {
      throw new Error('无法打开 Markdown：文件不是 UTF-8 文本。')
    }
    const parsed = parseMarkdown(source)
    const { html, lines } = parsed
    let units = parsed.units
    const template = document.createElement('template')
    template.innerHTML = html
    // Relative images, audio and video load from the session's folder once the session is known (attach); until then
    // nothing loads.
    for (const [tag, attribute, key] of LOCAL_MEDIA) {
      for (const element of template.content.querySelectorAll(`${tag}[${attribute}]`)) {
        const src = element.getAttribute(attribute)
        if (!isRelative(src)) continue
        element.dataset[key] = src
        element.removeAttribute(attribute)
      }
    }
    for (const link of template.content.querySelectorAll('a[href]')) {
      const href = link.getAttribute('href')
      if (href.startsWith('#')) continue
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) {
        link.setAttribute('target', '_blank')
        link.setAttribute('rel', 'noopener noreferrer')
      } else {
        link.dataset.mdLocal = ''
        link.removeAttribute('title')
        link.dataset.tooltip = t('markdown.localLink', { path: href })
      }
    }
    const container = document.createElement('div')
    container.className = 'office-document office-md markdown'
    container.style.width = `${NATURAL_WIDTH}px`
    container.addEventListener('click', onDocumentClick)
    const nodes = [...template.content.childNodes]
    const sections = []
    let current = null
    const open = () => {
      current = document.createElement('section')
      current.className = 'md-unit'
      sections.push(current)
      container.append(current)
    }
    for (const node of nodes) {
      if (node.nodeType === 1 && node.hasAttribute('data-md-unit')) open()
      else if (!current) {
        if (node.nodeType === 3 && !node.data.trim()) continue
        open()
      }
      current.append(node)
    }
    // The text before the first heading rendered nothing (only link definitions): it is not a section.
    if (units[0]?.level === 0 && (!sections.length || sections[0].querySelector('[data-md-unit]'))) {
      units = units.slice(1)
    }
    if (!units.length) throw new Error('Markdown 文件是空的。')
    offscreenHost().append(container)
    const doc = new MarkdownDocument(container, units, lines)
    if (diagramBlocks(container).length) {
      await doc.renderDiagrams()
      doc.stopTheme = watch(() => theme.key, () => { void doc.renderDiagrams() })
    }
    return doc
  }

  /** Draw the diagrams in the colours of the current theme (again after the theme changes). */
  async renderDiagrams() {
    const run = ++this.diagramRun
    await renderDiagrams(this.container, theme, () => run === this.diagramRun && this.container.isConnected)
  }

  /** cloneNode keeps markup but not the copy / anchor / local-link handler. Resolve targets in the clicked column. */
  cloneForTranslation() {
    const copy = this.container.cloneNode(true)
    copy.addEventListener('click', onDocumentClick)
    return copy
  }

  get pages() { return this.pagesOf(this.container) }
  /** 渲染结果（或它的副本，如译文视图）里的节。 */
  pagesOf(root) { return [...root.querySelectorAll(':scope > section.md-unit')] }
  get pageCount() { return this.units.length }
  page(pageNumber) { return this.pages[pageNumber - 1] ?? null }

  /** 节的标题（第一个标题之前的内容为空串）。 */
  title(pageNumber) { return this.units[pageNumber - 1]?.title ?? '' }
  level(pageNumber) { return this.units[pageNumber - 1]?.level ?? 0 }

  /** 上级标题（没有为 0）。第一个标题之前的内容没有上级，也不是任何标题的上级。 */
  parent(pageNumber) {
    const level = this.level(pageNumber)
    if (!level) return 0
    for (let page = pageNumber - 1; page >= 1; page -= 1) {
      const candidate = this.level(page)
      if (candidate && candidate < level) return page
    }
    return 0
  }

  /** 节及其全部下层标题的最后一节。 */
  subtreeEnd(pageNumber) {
    const level = this.level(pageNumber)
    if (!level) return pageNumber
    let end = pageNumber
    while (end < this.units.length && this.level(end + 1) > level) end += 1
    return end
  }

  /** 位置落在第 page 节时的聚焦 / 讲解单位：层级不超过 depth 的最近上级（没有这样的上级时取最上层的那个）。 */
  focusUnit(pageNumber, depth) {
    let page = pageNumber
    while (this.level(page) > depth) {
      const parent = this.parent(page)
      if (!parent) break
      page = parent
    }
    return page
  }

  /** 讲解单位（层级 depth 下）的最后一节：直到下一个层级不超过 max(depth, 自身层级) 的标题之前；开头内容只有自己。 */
  unitEnd(pageNumber, depth) {
    const level = this.level(pageNumber)
    if (!level) return pageNumber
    const threshold = Math.max(depth, level)
    let end = pageNumber
    while (end < this.units.length && this.level(end + 1) > threshold) end += 1
    return end
  }

  /** 从这一节向外的各级上级（含自身），由深到浅。 */
  chain(pageNumber) {
    const chain = []
    for (let page = pageNumber; page; page = this.parent(page)) chain.push(page)
    return chain
  }

  /** 讲解单位（层级 depth 下）的全部原文。 */
  unitText(pageNumber, depth) {
    const unit = this.units[pageNumber - 1]
    if (!unit) return ''
    return this.lines.slice(unit.start, this.units[this.unitEnd(pageNumber, depth) - 1].end).join('\n').trim()
  }

  /** 提问用：当前标题与它自己的内容，加上全部下层标题（不含内容）。 */
  outlineText(pageNumber) {
    const unit = this.units[pageNumber - 1]
    if (!unit) return ''
    const own = this.lines.slice(unit.start, unit.end).join('\n').trim()
    const below = []
    for (let page = pageNumber + 1; page <= this.subtreeEnd(pageNumber); page += 1) {
      const child = this.units[page - 1]
      below.push(`${'  '.repeat(Math.max(0, child.level - unit.level - 1))}${'#'.repeat(child.level)} ${child.title}`)
    }
    return below.length ? `${own}\n\n【下层标题（不含内容）】\n${below.join('\n')}` : own
  }

  /** 节的原文（翻译可用性抽查等按「页」取文字的地方）。 */
  pageText(pageNumber) {
    const unit = this.units[pageNumber - 1]
    return unit ? this.lines.slice(unit.start, unit.end).join('\n').trim() : ''
  }

  /** Natural (unscaled) layout of the rendered sections, like an Office document's pages. */
  layout() {
    const root = this.container
    return {
      width: root.offsetWidth,
      height: root.offsetHeight,
      pages: this.pages.map(element => ({
        left: element.offsetLeft, top: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight,
      })),
    }
  }

  /** Move the rendered container into a visible frame; returns the release callback. */
  adopt(frame) {
    frame.append(this.container)
    return () => { if (this.container.parentElement === frame) this.host.append(this.container) }
  }

  /**
   * 「课件使用主题配色」 does not apply: Markdown is always drawn with the theme's page and text colours
   * (office.css / .markdown use the --nw-* tokens, diagrams follow the theme), whether the setting is on or off.
   */
  setTheme() {}

  /** Relative images, audio and video resolve against the Markdown file's folder through the session's asset route. */
  attach(sessionId) {
    const url = src => `/api/learning/sessions/${encodeURIComponent(sessionId)}/asset?src=${encodeURIComponent(src)}`
    for (const element of this.container.querySelectorAll('[data-md-src]')) element.setAttribute('src', url(element.dataset.mdSrc))
    for (const element of this.container.querySelectorAll('[data-md-poster]')) element.setAttribute('poster', url(element.dataset.mdPoster))
  }

  destroy() {
    this.diagramRun += 1
    this.stopTheme?.()
    this.container.remove()
  }
}

const clip = (text, limit) => (text.length > limit ? `${text.slice(0, limit - 20)}\n【内容节选】` : text)

/**
 * 本轮材料（同 prepareMaterials 的返回形状）：讲解发送讲解单位的全部原文，提问发送当前标题的内容与下层标题；
 * 临近材料是前后各 range 个讲解单位（不含当前单位的下层），只发文字。
 * @param {MarkdownDocument} doc
 */
export function prepareMarkdown(doc, snapshot, signal, range, depth) {
  signal.throwIfAborted()
  const page = snapshot.pageNumber
  const text = snapshot.kind === 'explain' ? doc.unitText(page, depth) : doc.outlineText(page)
  const units = (from, step, count) => {
    const found = []
    for (let candidate = from; found.length < count && candidate >= 1 && candidate <= doc.pageCount; candidate += step) {
      if (Math.abs(candidate - page) > NEARBY_WINDOW) break
      if (doc.focusUnit(candidate, depth) === candidate) found.push(candidate)
    }
    return found
  }
  const nearby = [...units(page - 1, -1, range.before).reverse(), ...units(doc.unitEnd(page, depth) + 1, 1, range.after)]
  return Promise.resolve({
    currentPage: { pageNumber: page, text: clip(text, TEXT_LIMIT) },
    nearbyPages: nearby.map(pageNumber => ({ pageNumber, text: clip(doc.unitText(pageNumber, depth), NEARBY_TEXT_LIMIT) })),
  })
}
