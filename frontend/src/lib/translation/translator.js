// 课件速读「一键翻译」的状态与调度（一个会话一份，随学习区卸载销毁）。
// - 可用性：抽查页面的文字量，扫描件等提取不到足够文字的课件不能翻译。
// - 只翻预览区附近的页：DocumentPreview 每次给出「当前需要」的页（按优先顺序），排队中但已不需要的页撤掉，
//   最多 2 页同时进行；结果按页保存，关闭翻译再打开时已译的页直接显示，换源语言或目标语言作废全部译文。
// - 引擎：设置里为「翻译」选的模型（经服务端按页缓存）；失败时改用浏览器内置翻译，仍失败才报错。
// PDF 的译文按文本块覆盖在页面位图上（pages 里带 blocks）；PPT / Word 的译文排进课件 DOM 的副本（view）。
import { apiTranslatePage } from '@/api/Index.js'
import { MAX_TRANSLATION_BLOCKS, MAX_TRANSLATION_CHARS, MAX_BLOCK_CHARS } from '../../../../src/lib/translation-limits'
import { builtinTranslate } from './builtin.js'
import { enoughText, letterCount, needsTranslation } from './languages.js'
import { OfficeTranslation } from './office.js'
import { pdfBlocks } from './pdf-blocks.js'
import { planFormula } from './formula.js'

const CONCURRENCY = 2
const settled = block => block.status === 'translated' || block.status === 'unchanged'
/** 判断可用性时最多抽查的页数（均匀分布在整份课件里）。 */
const SAMPLE_PAGES = 12

// Keep existing IDs for paragraphs the server already accepts. Longer prose is split *after* protecting math,
// so every piece participates in the same page hash, checkpoint, retry and browser-fallback protocol.
const PIECE_CHARS = 3_000

// The server limits both block count and UTF-16 length. Ordinary pages retain their original request and cache key.
function splitPage(blocks) {
  const fragments = []
  let start = 0, size = 0
  for (let i = 0; i < blocks.length; i++) {
    const length = blocks[i].text.length
    if (i - start === MAX_TRANSLATION_BLOCKS || size + length > MAX_TRANSLATION_CHARS) {
      fragments.push(blocks.slice(start, i))
      start = i
      size = 0
    }
    size += length
  }
  fragments.push(start ? blocks.slice(start) : blocks)
  return fragments
}

// Hash bounded pieces so that even the page identity does not require one giant serialized request.
async function pageDigest(source, fragments, signal) {
  const encoder = new TextEncoder()
  const digest = async value => {
    const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(value)))
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
  }
  const hashes = []
  for (const blocks of fragments) {
    signal.throwIfAborted()
    hashes.push(await digest(blocks))
  }
  return digest([source, hashes])
}

function textPart(id, text) {
  const core = text.trim()
  const start = text.indexOf(core)
  return { id, text, core, lead: text.slice(0, start), trail: text.slice(start + core.length) }
}

function translationParts(plan, block) {
  return plan.segments.flatMap((segment, index) => {
    if (segment.math) return segment
    const id = plan.segments.length === 1 ? `b${block}` : `b${block}s${index}`
    const { text } = segment
    if (text.length <= MAX_BLOCK_CHARS || text.trim().length <= MAX_BLOCK_CHARS) return textPart(id, text)
    const pieces = []
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + PIECE_CHARS, text.length)
      if (end < text.length) {
        // Prefer a word/sentence boundary. Never split a UTF-16 surrogate pair in a long unbroken word.
        let boundary = end
        while (boundary > start + PIECE_CHARS / 2 && !/[\s。！？；]/.test(text[boundary - 1])) boundary--
        if (boundary > start + PIECE_CHARS / 2) end = boundary
        else if (/[\uDC00-\uDFFF]/.test(text[end])) end--
      }
      pieces.push(textPart(`${id}p${start}`, text.slice(start, end)))
      start = end
    }
    return pieces
  })
}

/** A cancelled queued retry goes back to its partial result, not to an unseen page. */
function unqueue(pages, number) {
  const state = pages.get(number)
  if (state.error !== undefined) pages.set(number, { ...state, status: 'error' })
  else pages.delete(number)
}

/**
 * @typedef {{ status: 'loading'|'done'|'error', blocks?: import('./pdf-blocks.js').PdfBlock[],
 *   texts?: Array<string|null>, blockStates?: Record<string, {id: string, status: string, text?: string, browser?: boolean}>, engine?: 'gateway'|'browser'|'mixed', error?: string }} PageTranslation
 *   texts[i] 为第 i 个文本块（PDF）/ 段落（Office）的译文，null 表示不需要翻译（保持原文）
 * @typedef {{ available: boolean|null, enabled: boolean, busy: boolean, pages: Map<number, PageTranslation>,
 *   view: OfficeTranslation|null }} TranslatorSnapshot
 */
export class PreviewTranslator {
  /**
   * @param {{ sessionId: string, document: { kind: 'pdf'|'pptx'|'docx'|'md', pdf?: object, office?: object },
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
      letters.push(content.items.reduce((sum, item) => item.dir === 'ttb' ? sum : sum + letterCount(item.str), 0))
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
    const pages = this.snapshot.pages
    if (!this.queue.length && pageNumbers.every(page => pages.has(page))) return
    const queued = new Set(this.queue)
    let next = null
    this.queue = []
    for (const page of pageNumbers) {
      if (queued.delete(page)) this.queue.push(page)
      else if (!pages.has(page)) {
        this.queue.push(page)
        next ??= new Map(pages)
        next.set(page, { status: 'loading' })
      }
    }
    for (const page of queued) {
      next ??= new Map(pages)
      unqueue(next, page)
    }
    if (next) this.publishPages(next)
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
    for (const page of this.queue) unqueue(pages, page)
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
      const parts = plans.map((plan, index) => plan.keepOriginal ? [] : translationParts(plan, index))
      const wanted = []
      const blockStates = {}
      plans.forEach((plan, blockIndex) => {
        if (plan.keepOriginal) {
          blockStates[`b${blockIndex}`] = { id: `b${blockIndex}`, status: 'unchanged', text: sources[blockIndex] }
          return
        }
        for (const part of parts[blockIndex]) {
          if (part.math || !part.core) continue
          if (needsTranslation(part.core, target, source)) {
            wanted.push({ id: part.id, text: part.core })
            blockStates[part.id] = previous?.blockStates?.[part.id] ?? { id: part.id, status: 'missing' }
          } else {
            blockStates[part.id] = { id: part.id, status: 'unchanged', text: part.core }
          }
        }
      })
      let failure = ''
      if (wanted.length) {
        const fragments = splitPage(wanted)
        const pageHash = fragments.length > 1 ? await pageDigest(source, fragments, controller.signal) : null
        for (const [index, blocks] of fragments.entries()) {
          if (version !== this.version) return
          const request = { page: pageNumber, source, target, blocks }
          if (pageHash) request.fragment = { pageHash, index }
          try {
            const result = await this.translate(this.sessionId, request, controller.signal)
            if (version !== this.version) return
            for (const block of result.blocks) {
              // Keep browser-only successes until the model supplies a definitive result.
              if (settled(block) || !settled(blockStates[block.id])) blockStates[block.id] = block
            }
            failure ||= result.error ?? ''
          } catch (error) {
            if (version !== this.version) return
            failure ||= error instanceof Error ? error.message : ''
          }
        }
        const missing = wanted.filter(block => !settled(blockStates[block.id]))
        if (missing.length) {
          try {
            const translated = await this.fallback(missing.map(block => block.text), { source, target, signal: controller.signal })
            missing.forEach((block, index) => {
              const text = typeof translated[index] === 'string' ? translated[index].trim() : ''
              if (text) blockStates[block.id] = { id: block.id, status: text === block.text ? 'unchanged' : 'translated', text, browser: true }
            })
          } catch { /* Keep validated model results and allow retry of only the missing blocks. */ }
        }
      }
      if (version !== this.version) return
      const texts = sources.map((_, blockIndex) => this.assemble(plans[blockIndex], parts[blockIndex], blockStates))
      let complete = true, browser = false, gateway = false
      for (const { id } of wanted) {
        const block = blockStates[id]
        if (!settled(block)) complete = false
        else if (block.browser) browser = true
        else gateway = true
      }
      const engine = browser ? (gateway ? 'mixed' : 'browser') : 'gateway'
      if (!pdf) this.snapshot.view?.apply(pageNumber, texts, {
        restore: index => parts[index].every(part => part.math || !part.core || blockStates[part.id]?.status === 'unchanged'),
      })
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
