// Markdown 课件的译文：MarkdownDocument 以标题划节（section.md-unit），每一节就是翻译的一「页」。
// 一节里有标题、正文、列表、表格、引用与行内结构。这里把译文分成互不跨越语义边界的文本片段：
// 同一父节点里连续的文字算一段（连续普通文本可以合并），遇到任何元素——链接、强调、行内代码、公式、图片、
// 标题、列表、表格单元格……——都先结束当前段，再在元素内部另起一段。因此链接标签、强调文字、公式 / 代码
// 两侧的文字各有自己的译文归属，不会把一整句按长度切进 <a> 或 <strong>。代码块 / 行内代码、公式
// （KaTeX / MathML）、图片、图表等结构节点既不收集文字，也不会被替换；原件完全不动。
import { isPureFormula } from './formula.js'

const STRUCTURE = [
  'pre', 'code', 'kbd', 'samp', 'var', 'img', 'picture', 'svg', 'canvas', 'video', 'audio', 'iframe',
  'object', 'embed', 'button', 'input', 'select', 'textarea', 'script', 'style', 'noscript', 'template',
  'math', 'mjx-container',
  '.katex', '.katex-display', '.katex-error', '.math-failed', '.MathJax', '.md-diagram', '[data-diagram]',
].join(',')

const isElement = node => node?.nodeType === 1
const structure = element => element.matches(STRUCTURE)

/**
 * 一节里的文本片段：每个片段是同一父节点下连续的文本节点，元素（包括行内元素）是片段边界。
 * 结构节点被跳过，所以公式 / 代码 / 图片两侧的文字各自成段。
 * @returns {{ nodes: Text[] }[]}
 */
function textRuns(root) {
  const runs = []
  const visit = (parent) => {
    let run = null
    const flush = () => {
      if (run) runs.push(run)
      run = null
    }
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        if (!run) run = { nodes: [] }
        run.nodes.push(child)
        continue
      }
      flush()
      if (isElement(child) && !structure(child)) visit(child)
    }
    flush()
  }
  visit(root)
  return runs
}

/** 片段原文（空白折叠）。只有空白或为空的片段不翻译。 */
function runText(run) {
  return run.nodes.map(node => node.data).join('').replace(/\s+/g, ' ').trim()
}

/** 片段两侧原有的空白：相邻片段之间靠它保持词距。 */
function runWhitespace(run) {
  const raw = run.nodes.map(node => node.data).join('')
  return {
    leading: raw.match(/^\s+/)?.[0] ?? '',
    trailing: raw.match(/\s+$/)?.[0] ?? '',
  }
}

export class MarkdownTranslation {
  /**
   * @param {import('../documents/markdown.js').MarkdownDocument} office
   * @param {HTMLElement[]} pages 副本里的节（OfficeTranslation 已经克隆好）
   */
  constructor(office, pages) {
    this.office = office
    this.pages = pages
    this.selector = office.kind === 'md' ? null : 'p'
  }

  /** 原件与副本里一一对应的文本片段；只保留原件里有文字的片段。 */
  blocks(pageNumber) {
    const source = this.office.page(pageNumber)
    const target = this.pages[pageNumber - 1]
    if (!source || !target) return []
    const sources = this.selector ? [...source.querySelectorAll(this.selector)] : [source]
    const targetRoots = this.selector ? [...target.querySelectorAll(this.selector)] : [target]
    return sources.flatMap((root, rootIndex) => {
      const targets = targetRoots[rootIndex] ? textRuns(targetRoots[rootIndex]) : []
      return textRuns(root).map((run, index) => ({ source: run, target: targets[index], root, targetRoot: targetRoots[rootIndex] }))
        .filter(item => item.target && runText(item.source))
    })
  }

  texts(pageNumber, { filterFormula = false } = {}) {
    const checked = new Map()
    return this.blocks(pageNumber).map(({ source }) => {
      const parent = source.nodes[0].parentElement?.closest('p, li, th, td, h1, h2, h3, h4, h5, h6')
      if (filterFormula && parent?.querySelector('sup, sub')) {
        if (!checked.has(parent)) checked.set(parent, isPureFormula(parent.textContent))
        if (checked.get(parent)) return ''
      }
      return runText(source)
    })
  }

  apply(pageNumber, texts, indexes, restore) {
    this.blocks(pageNumber).forEach(({ source, target }, index) => {
      if (typeof texts[index] === 'string') {
        const { leading, trailing } = runWhitespace(source)
        target.nodes[0].data = `${leading}${texts[index]}${trailing}`
        for (let i = 1; i < target.nodes.length; i++) target.nodes[i].data = ''
        indexes.add(index)
      } else if (indexes.has(index) && restore?.(index)) {
        // A model-confirmed original supersedes the browser translation. Keep each original node and its whitespace.
        target.nodes.forEach((node, i) => { node.data = source.nodes[i].data })
        indexes.delete(index)
      }
    })
  }
}
