// PPT / Word 课件：用 @vue-office 渲染一次，渲染结果（DOM）同时用于文件预览、
// 页面文字提取与讲解用的页面截图。渲染在屏幕外的宿主节点里完成，预览挂载时把
// 同一个容器移入预览区，卸载时移回宿主；页面不会被渲染第二次。
import { createApp, h } from 'vue'
import { domToJpeg } from 'modern-screenshot'
import './office.css'
import { originalColors, themeOfficePages } from './office-theme.js'

const PAGE_SELECTORS = { pptx: '.pptx-preview-slide-wrapper', docx: 'section.docx' }
const PPTX_WIDTH = 960
const HOST_ID = 'deckrush-office-host'

function offscreenHost() {
  let host = document.getElementById(HOST_ID)
  if (!host) {
    host = document.createElement('div')
    host.id = HOST_ID
    host.setAttribute('aria-hidden', 'true')
    // opacity 而不是 visibility：innerText 会跳过 visibility:hidden 的内容。
    Object.assign(host.style, {
      position: 'fixed', left: '-100000px', top: '0', opacity: '0', pointerEvents: 'none', zIndex: '-1',
    })
    document.body.append(host)
  }
  return host
}

async function officeComponent(kind) {
  if (kind === 'pptx') return (await import('@vue-office/pptx/lib/v3/vue-office-pptx.mjs')).default
  await import('@vue-office/docx/lib/v3/index.css')
  return (await import('@vue-office/docx/lib/v3/vue-office-docx.mjs')).default
}

const OPTIONS = {
  pptx: { width: PPTX_WIDTH },
  // 按 Word 保存时记录的分页切页，让每个 section 对应一页。
  docx: { inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: false },
}

/** Offset of `element` inside `root`, in CSS pixels before any ancestor transform. */
function offsetWithin(element, root) {
  let left = 0, top = 0, node = element
  while (node && node !== root) {
    left += node.offsetLeft
    top += node.offsetTop
    node = node.offsetParent
  }
  return { left, top }
}

// The PPTX renderer exposes the title placeholders only in its rendered event. Keep the
// strings, not a reference to the whole parsed archive. The DOM is the fallback for custom slides.
function slideTitle(slide) {
  const title = slide.nodes?.find(node => node.type === 'title' || node.type === 'ctrTitle')
  return title?.textBody?.paragraphs?.map(paragraph =>
    paragraph.rows.map(row => row.isBr ? ' ' : row.text).join('')).join(' ').replace(/\s+/g, ' ').trim()
}

export class OfficeDocument {
  constructor(kind, container, app) {
    this.kind = kind
    this.container = container
    this.app = app
    this.host = container.parentElement
    /** 「课件使用主题配色」：当前配色的 key（'' 为原色）与换色轮次（新的一轮开始时旧的停下）。 */
    this.themeKey = ''
    this.themeRun = 0
  }

  static async render(blob, kind) {
    const component = await officeComponent(kind)
    const container = document.createElement('div')
    container.className = `office-document office-${kind}`
    offscreenHost().append(container)
    const src = await blob.arrayBuffer()
    let app = null, rendered
    try {
      rendered = await new Promise((resolve, reject) => {
        app = createApp({
          render: () => h(component, { src, options: OPTIONS[kind], onRendered: resolve, onError: reject }),
        })
        app.mount(container)
      })
    } catch {
      app?.unmount()
      container.remove()
      throw new Error(kind === 'pptx' ? '无法打开 PPT：文件可能损坏或不是 .pptx 格式。' : '无法打开 Word：文件可能损坏或不是 .docx 格式。')
    }
    const document_ = new OfficeDocument(kind, container, app)
    if (rendered?.slides) document_.slideTitles = rendered.slides.map(slideTitle)
    if (!document_.pageCount) {
      document_.destroy()
      throw new Error('课件中没有可显示的页面。')
    }
    return document_
  }

  get pages() { return this.pagesOf(this.container) }
  /** 渲染结果（或它的副本，如译文视图）里的页面元素。 */
  pagesOf(root) { return [...root.querySelectorAll(PAGE_SELECTORS[this.kind])] }
  get pageCount() { return this.pages.length }
  page(pageNumber) { return this.pages[pageNumber - 1] ?? null }

  /** Natural (unscaled) layout of the rendered pages. */
  layout() {
    const root = this.container
    return {
      width: root.offsetWidth,
      height: root.offsetHeight,
      pages: this.pages.map((element) => {
        const { left, top } = offsetWithin(element, root)
        return { left, top, width: element.offsetWidth, height: element.offsetHeight }
      }),
    }
  }

  /** Move the rendered container into a visible frame; returns the release callback. */
  adopt(frame) {
    frame.append(this.container)
    return () => { if (this.container.parentElement === frame) this.host.append(this.container) }
  }

  /** 按配色给全部页面换色（null 还原）；同一配色不重复处理。 */
  async setTheme(palette) {
    const key = palette?.key ?? ''
    if (key === this.themeKey) return
    this.themeKey = key
    const run = ++this.themeRun
    await themeOfficePages(this.pages, palette, () => run === this.themeRun)
  }

  pageText(pageNumber) {
    const element = this.page(pageNumber)
    return element ? element.innerText.replace(/\n{3,}/g, '\n\n').trim() : ''
  }

  async pageImage(pageNumber) {
    const element = this.page(pageNumber)
    if (!element) throw new Error('当前页图片准备失败。')
    const scale = Math.min(2, 1800 / Math.max(element.offsetWidth, element.offsetHeight, 1))
    try {
      // 换过主题配色的页面，截图副本换回原色：模型看到的是课件原样。
      return await domToJpeg(element, { scale, quality: 0.9, backgroundColor: '#ffffff', onCloneEachNode: originalColors })
    } catch {
      throw new Error('当前页图片准备失败。')
    }
  }

  destroy() {
    this.app?.unmount()
    this.app = null
    this.container.remove()
  }
}

/** Lesson materials for one Office document, same contract as PdfMaterials. */
export class OfficeMaterials {
  constructor(officeDocument) {
    this.document = officeDocument
    this.images = new Map()
  }

  async text(pageNumber, signal) {
    signal.throwIfAborted()
    return this.document.pageText(pageNumber)
  }

  async material(pageNumber, signal, withImage = true) {
    const text = await this.text(pageNumber, signal)
    if (!withImage) return { pageNumber, text }
    let image = this.images.get(pageNumber)
    if (!image) {
      image = await this.document.pageImage(pageNumber)
      signal.throwIfAborted()
      this.images.set(pageNumber, image)
      if (this.images.size > 3) this.images.delete(this.images.keys().next().value)
    }
    return { pageNumber, text, image }
  }

  destroy() {
    this.images.clear()
    this.document.destroy()
  }
}
