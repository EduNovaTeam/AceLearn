// 课件速读「一键翻译」的状态与调度（一个会话一份，随学习区卸载销毁）。
// - 可用性：抽查页面的文字量，扫描件等提取不到足够文字的课件不能翻译。
// - 只翻预览区附近的页：DocumentPreview 每次给出「当前需要」的页（按优先顺序），排队中但已不需要的页撤掉，
//   最多 2 页同时进行；结果按页保存，关闭翻译再打开时已译的页直接显示，换源语言或目标语言作废全部译文。
// - 引擎：设置里为「翻译」选的模型（经服务端按页缓存）；失败时改用浏览器内置翻译，仍失败才报错。
// PDF 的译文按文本块覆盖在页面位图上（pages 里带 blocks）；PPT / Word 的译文排进课件 DOM 的副本（view）。
import { apiTranslatePage } from '@/api/Index.js'
import { builtinTranslate } from './builtin.js'
import { enoughText, letterCount, needsTranslation } from './languages.js'
import { OfficeTranslation } from './office.js'
import { pdfBlocks } from './pdf-blocks.js'
import { planFormula } from './formula.js'

const CONCURRENCY = 2
/** 判断可用性时最多抽查的页数（均匀分布在整份课件里）。 */
const SAMPLE_PAGES = 12

/**
 * @typedef {{ status: 'loading'|'done'|'error', blocks?: import('./pdf-blocks.js').PdfBlock[],
 *   texts?: Array<string|null>, blockStates?: Record<string, {id: string, status: string, text?: string}>, engine?: 'gateway'|'browser'|'mixed', error?: string }} PageTranslation
 *   texts[i] 为第 i 个文本块（PDF）/ 段落（Office）的译文，null 表示不需要翻译（保持原文）
 * @typedef {{ available: boolean|null, enabled: boolean, busy: boolean, pages: Map<number, PageTranslation>,
 *   view: OfficeTranslation|null }} TranslatorSnapshot
 */
export class PreviewTranslator {
  /**
   * @param {{ sessionId: string, document: { kind: 'pdf'|'pptx'|'docx', pdf?: object, office?: object },
   *   translate?: typeof apiTranslatePage, fallback?: typeof builtinTranslate, formulaFilter?: boolean }} options
   *   formulaFilter：「设置 → 阅读」的「翻译时过滤公式」，仅跳过整段纯公式。
   */
  constructor({ sessionId, document, translate = apiTranslatePage, fallback = builtinTranslate, formulaFilter = false }) {
    this.sessionId = sessionId
    this.document = document
    this.translate = translate
    this.fallback = fallback
    this.filterFormula = formulaFilter === true
    /** @type {TranslatorSnapshot} */
    this.snapshot = { available: null, enabled: false, busy: false, pages: new Map(), view: null }
    this.config = null
    this.version = 0
    /** 排队（尚未开始）的页，按优先顺序。 */
    this.queue = []
    this.running = 0
    this.controllers = new Set()
    this.operations = new Set()
    this.paused = false
    this.wanted = []
    this.listeners = new Set()
    this.closed = false
    this.getSnapshot = () => this.snapshot
    this.subscribe = (listener) => {
      this.listeners.add(listener)
      return () => { this.listeners.delete(listener) }
    }
  }

  publish(update) {
    if (this.closed) return
    this.snapshot = { ...this.snapshot, ...update }
    for (const listener of this.listeners) listener()
  }

  publishPages(pages) {
    this.publish({ pages, busy: [...pages.values()].some(page => page.status === 'loading') })
  }

  /** 抽查文字量，决定能否翻译（available）。 */
  async check() {
    let available = false
    try {
      available = enoughText(await this.sampleLetters())
    } catch {
      available = false
    }
    this.publish({ available })
  }

  async sampleLetters() {
    if (this.document.kind !== 'pdf') {
      const { office } = this.document
      return Array.from({ length: office.pageCount }, (_, index) => letterCount(office.pageText(index + 1)))
    }
    const { pdf } = this.document
    const count = Math.min(SAMPLE_PAGES, pdf.numPages)
    const pages = [...new Set(Array.from({ length: count }, (_, index) => 1 + Math.floor((index * pdf.numPages) / count)))]
    const letters = []
    for (const pageNumber of pages) {
      const content = await (await pdf.getPage(pageNumber)).getTextContent()
      letters.push(content.items.reduce((sum, item) => sum + letterCount(item.str), 0))
    }
    return letters
  }

  /**
   * 源语言（'auto' 或语言代码）、目标语言与「翻译时过滤公式」；任一项变化时作废已有译文，
   * 进行中的请求一并取消，已译的页（含刚译过的纯公式）回到原文，再按需重新翻译。
   * 省略 filterFormula 时保持当前值。
   */
  configure({ source, target, filterFormula = this.filterFormula }) {
    const filter = filterFormula === true
    if (this.config?.source === source && this.config?.target === target && this.filterFormula === filter) return
    this.config = { source, target }
    this.filterFormula = filter
    this.cancel()
    this.snapshot.view?.destroy()
    this.publish({ pages: new Map(), view: this.snapshot.enabled ? this.officeView() : null, busy: false })
  }

  /** 「翻译时过滤公式」开关；切换走 configure，取消旧请求并清空已译页。 */
  setFormulaFilter(enabled) {
    if (!this.config) {
      this.filterFormula = enabled === true
      return
    }
    this.configure({ ...this.config, filterFormula: enabled === true })
  }

  officeView() {
    return this.document.kind === 'pdf' ? null : new OfficeTranslation(this.document.office)
  }

  /** 打开 / 关闭翻译。关闭时取消进行中与排队的页，已译的页保留，再打开直接显示。 */
  setEnabled(enabled) {
    if (enabled === this.snapshot.enabled || (enabled && !this.snapshot.available)) return
    if (!enabled) {
      this.cancel()
      this.publish({ enabled: false, busy: false, pages: new Map([...this.snapshot.pages].filter(([, page]) => page.status === 'done')) })
      return
    }
    this.publish({ enabled: true, view: this.snapshot.view ?? this.officeView() })
  }

  /**
   * 当前需要翻译的页（按优先顺序）。还没开始的页排进队列；排队中但不在其中的页撤掉（滚动经过的页不再花费）；
   * 已译、进行中或失败的页不重复请求（失败的页由 retry 重试）。
   */
  request(pageNumbers) {
    this.wanted = pageNumbers
    if (this.paused || this.closed) return
    if (!this.snapshot.enabled || !this.config) return
    const wanted = new Set(pageNumbers)
    const pages = new Map(this.snapshot.pages)
    for (const pageNumber of this.queue) if (!wanted.has(pageNumber)) pages.delete(pageNumber)
    const queued = new Set(this.queue)
    this.queue = pageNumbers.filter(pageNumber => queued.has(pageNumber) || !pages.has(pageNumber))
    for (const pageNumber of this.queue) pages.set(pageNumber, { status: 'loading' })
    this.publishPages(pages)
    this.pump()
  }

  retry(pageNumber) {
    if (this.paused || !this.snapshot.enabled || this.snapshot.pages.get(pageNumber)?.status !== 'error') return
    const pages = new Map(this.snapshot.pages)
    pages.set(pageNumber, { ...pages.get(pageNumber), status: 'loading' })
    this.queue.unshift(pageNumber)
    this.publishPages(pages)
    this.pump()
  }

  pump() {
    while (!this.paused && !this.closed && this.running < CONCURRENCY && this.queue.length) {
      const pageNumber = this.queue.shift()
      const version = this.version
      this.running++
      const work = this.run(pageNumber, version).finally(() => {
        this.operations.delete(work)
        this.running--
        this.pump()
      })
      this.operations.add(work)
    }
  }

  /** Leaving a courseware stops queued pages, but lets the already running translations finish and save. */
  async settle() {
    this.paused = true
    const pages = new Map(this.snapshot.pages)
    for (const page of this.queue) pages.delete(page)
    this.queue = []
    this.publishPages(pages)
    await Promise.allSettled([...this.operations])
  }

  /** A failed session checkpoint keeps the old document open and restores its visible translation queue. */
  resume() {
    if (!this.paused || this.closed) return
    this.paused = false
    this.request(this.wanted)
  }

  setPage(pageNumber, state) {
    const pages = new Map(this.snapshot.pages)
    pages.set(pageNumber, state)
    this.publishPages(pages)
  }

  /** PDF：文本块（含位置）；Office：译文副本里各段的原文。 */
  async blocks(pageNumber) {
    if (this.document.kind !== 'pdf') return this.snapshot.view?.texts(pageNumber, { filterFormula: this.filterFormula }) ?? []
    const page = await this.document.pdf.getPage(pageNumber)
    return pdfBlocks((await page.getTextContent()).items, page.getViewport({ scale: 1 }))
  }

  async run(pageNumber, version) {
    const controller = new AbortController()
    this.controllers.add(controller)
    const { source, target } = this.config
    const pdf = this.document.kind === 'pdf'
    const previous = this.snapshot.pages.get(pageNumber)
    try {
      const blocks = await this.blocks(pageNumber)
      if (version !== this.version) return
      const sources = pdf ? blocks.map(block => block.text) : blocks
      // 每块按明确的公式片段拆开：公式片段原样保留，只有文字片段会送去翻译（混合段落因此不会把公式交给模型）。
      const plans = sources.map(text => planFormula(text, { filterFormula: this.filterFormula }))
      const parts = plans.map((plan, blockIndex) => plan.segments.map((segment, segmentIndex) => ({
        ...segment,
        id: segment.math ? '' : (plan.segments.length === 1 ? `b${blockIndex}` : `b${blockIndex}s${segmentIndex}`),
        core: segment.math ? '' : segment.text.trim(),
        lead: segment.math ? '' : (segment.text.match(/^\s*/)?.[0] ?? ''),
        trail: segment.math ? '' : (segment.text.match(/\s*$/)?.[0] ?? ''),
      })))
      const wanted = []
      const blockStates = {}
      plans.forEach((plan, blockIndex) => {
        if (plan.keepOriginal) {
          blockStates[`b${blockIndex}`] = { id: `b${blockIndex}`, status: 'unchanged', text: sources[blockIndex] }
          return
        }
        for (const part of parts[blockIndex]) {
          if (part.math || !part.core) continue
          if (needsTranslation(part.core, target)) {
            wanted.push({ id: part.id, text: part.core })
            blockStates[part.id] = previous?.blockStates?.[part.id] ?? { id: part.id, status: 'missing' }
          } else {
            blockStates[part.id] = { id: part.id, status: 'unchanged', text: part.core }
          }
        }
      })
      let failure = '', engine = 'gateway'
      if (wanted.length) {
        try {
          const result = await this.translate(this.sessionId, { page: pageNumber, source, target, blocks: wanted }, controller.signal)
          if (version !== this.version) return
          for (const block of result.blocks) blockStates[block.id] = block
          failure = result.error ?? ''
        } catch (error) {
          if (version !== this.version) return
          failure = error instanceof Error ? error.message : ''
        }
        const missing = wanted.filter(block => !['translated', 'unchanged'].includes(blockStates[block.id].status))
        if (missing.length) {
          try {
            const translated = await this.fallback(missing.map(block => block.text), { source, target, signal: controller.signal })
            missing.forEach((block, index) => {
              const text = typeof translated[index] === 'string' ? translated[index].trim() : ''
              if (text) blockStates[block.id] = { id: block.id, status: text === block.text ? 'unchanged' : 'translated', text }
            })
            const supplied = missing.some(block => ['translated', 'unchanged'].includes(blockStates[block.id].status))
            if (supplied) engine = missing.length < wanted.length ? 'mixed' : 'browser'
          } catch { /* Keep validated model results and allow retry of only the missing blocks. */ }
        }
      }
      if (version !== this.version) return
      const texts = sources.map((_, blockIndex) => this.assemble(plans[blockIndex], parts[blockIndex], blockStates))
      const complete = Object.values(blockStates).every(block => ['translated', 'unchanged'].includes(block.status))
      if (!pdf) this.snapshot.view?.apply(pageNumber, texts)
      this.setPage(pageNumber, { status: complete ? 'done' : 'error', texts, blockStates, engine,
        ...(!complete ? { error: failure } : {}), ...(pdf ? { blocks } : {}) })
    } catch (error) {
      if (version !== this.version || controller.signal.aborted) return
      this.setPage(pageNumber, { ...previous, status: 'error', error: error instanceof Error ? error.message : '' })
    } finally {
      this.controllers.delete(controller)
    }
  }

  /** 一块的最终文字：公式片段原样，文字片段用译文；没有任何文字片段被翻译时返回 null（保持原文）。 */
  assemble(plan, parts, blockStates) {
    if (plan.keepOriginal) return null
    let changed = false
    let text = ''
    for (const part of parts) {
      if (part.math || !part.core) {
        text += part.text
        continue
      }
      const state = blockStates[part.id]
      if (state?.status === 'translated') {
        changed = true
        text += `${part.lead}${state.text}${part.trail}`
      } else {
        text += part.text
      }
    }
    return changed ? text : null
  }

  /** 作废进行中与排队的页（它们的结果不再写回）。 */
  cancel() {
    this.version++
    this.queue = []
    for (const controller of this.controllers) controller.abort()
    this.controllers.clear()
  }

  destroy() {
    this.cancel()
    this.snapshot.view?.destroy()
    this.closed = true
    this.listeners.clear()
  }
}
