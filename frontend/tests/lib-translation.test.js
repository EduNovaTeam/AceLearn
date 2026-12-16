import { webcrypto } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  systemLanguage, enoughText, matchLanguage, needsTranslation, targetLanguage, translationSettings,
} from '@/lib/translation/languages.js'
import { pdfBlocks } from '@/lib/translation/pdf-blocks.js'
import { formulaSegments, isPureFormula, mathSpans, planFormula } from '@/lib/translation/formula.js'
import { blockPaint } from '@/lib/translation/paint.js'
import { shrinkToFit } from '@/lib/translation/fit.js'
import { OfficeTranslation, paragraphText } from '@/lib/translation/office.js'
import { MarkdownDocument } from '@/lib/documents/markdown.js'
import { builtinTranslate } from '@/lib/translation/builtin.js'
import { PreviewTranslator } from '@/lib/translation/translator.js'
import { COLUMN_GAP, pageRows, pairColumn, pairedBase, placeColumn, stackPages } from '@/lib/layout/preview.js'

describe('translation languages', () => {
  it('maps system language tags to the offered languages, Traditional Chinese by region or script', () => {
    expect(matchLanguage('zh-CN')).toBe('zh-Hans')
    expect(matchLanguage('zh')).toBe('zh-Hans')
    expect(matchLanguage('zh-TW')).toBe('zh-Hant')
    expect(matchLanguage('zh-Hant-HK')).toBe('zh-Hant')
    expect(matchLanguage('en-GB')).toBe('en')
    expect(matchLanguage('tlh')).toBeNull()
    expect(systemLanguage(['tlh', 'fr-CA', 'en'])).toBe('fr')
    expect(systemLanguage([])).toBe('en')
    expect(targetLanguage({ targetLanguage: 'browser' }, ['ja-JP'])).toBe('ja')
    expect(targetLanguage({ targetLanguage: 'de' }, ['ja-JP'])).toBe('de')
  })

  it('resolves the saved automatic target through OS preferences, not the interface or browser locale', () => {
    vi.stubGlobal('deckrush', { systemLanguages: ['tlh', 'zh_TW.UTF-8', 'en-US'] })
    try {
      expect(systemLanguage()).toBe('zh-Hant')
      expect(targetLanguage(translationSettings({ targetLanguage: 'browser' }))).toBe('zh-Hant')
      expect(targetLanguage(translationSettings({ targetLanguage: 'ko' }))).toBe('ko')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('defaults missing or unknown settings', () => {
    expect(translationSettings(null)).toEqual({ showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'browser' })
    expect(translationSettings({ showOriginal: false, sourceLanguage: 'xx', targetLanguage: 'ko' }))
      .toEqual({ showOriginal: false, sourceLanguage: 'auto', targetLanguage: 'ko' })
  })

  it('skips blocks without letters and blocks already written in the target script', () => {
    expect(needsTranslation('x^2 + y^2 = 1', 'en')).toBe(true)
    expect(needsTranslation('12.5 %  →  3', 'en')).toBe(false)
    expect(needsTranslation('信号与系统', 'zh-Hans', 'zh-Hans')).toBe(false)
    expect(needsTranslation('信号与系统', 'zh-Hans', 'auto')).toBe(true)
    expect(needsTranslation('電腦與網路', 'zh-Hans', 'auto')).toBe(true)
    expect(needsTranslation('電腦與網路', 'zh-Hans', 'zh-Hant')).toBe(true)
    expect(needsTranslation('情報処理', 'zh-Hans', 'ja')).toBe(true)
    expect(needsTranslation('Signals 信号', 'zh-Hans', 'zh-Hans')).toBe(true)
    expect(needsTranslation('Signals 信号', 'zh-Hans')).toBe(true)
    // 繁体目标：汉字可能是简体，仍然翻译。
    expect(needsTranslation('信号与系统', 'zh-Hant')).toBe(true)
    expect(needsTranslation('日本語のテキスト', 'ja')).toBe(false)
    expect(needsTranslation('中文课件', 'ja')).toBe(true)
    expect(needsTranslation('한국어', 'ko')).toBe(false)
  })

  it('needs enough letters per sampled page to call a courseware translatable', () => {
    expect(enoughText([])).toBe(false)
    expect(enoughText([0, 0, 0])).toBe(false)
    expect(enoughText([12])).toBe(false)
    expect(enoughText([40, 0])).toBe(true)
    expect(enoughText([9, 9, 0, 0, 0])).toBe(false)
  })
})

// pdf.js 的 scale 1 视口：PDF 坐标 y 轴向上，视口 y 轴向下（transform = [1, 0, 0, -1, 0, 高]）。
const viewport = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] }
const item = (str, x, y, size = 12, width = str.length * size * 0.5, extra = {}) => ({ str, transform: [size, 0, 0, size, x, 800 - y], width, hasEOL: false, ...extra })

describe('PDF text blocks', () => {
  it('joins the lines of a paragraph, keeps titles and list items apart and drops rotated text', () => {
    const blocks = pdfBlocks([
      item('Fourier Series', 60, 60, 24, 180),
      item('A periodic signal can be written as a sum', 60, 110, 12, 260, { hasEOL: true }),
      item('of complex exponentials.', 60, 125, 12, 150),
      item('• Linearity', 60, 160, 12, 80),
      item('• Time shift', 60, 175, 12, 80),
      { str: 'DRAFT', transform: [0, 12, -12, 0, 500, 400], width: 40, hasEOL: false },
    ], viewport)
    expect(blocks.map(block => block.text)).toEqual([
      'Fourier Series',
      'A periodic signal can be written as a sum of complex exponentials.',
      '• Linearity',
      '• Time shift',
    ])
    const [title, paragraph] = blocks
    expect(title.x).toBeCloseTo(60 / 600)
    expect(title.size).toBeCloseTo(24 / 600)
    expect(paragraph.y).toBeLessThan(110 / 800)
    expect(paragraph.y + paragraph.height).toBeGreaterThan(125 / 800)
    expect(paragraph.width).toBeCloseTo(260 / 600)
  })

  it('joins Chinese lines without spaces and re-joins words hyphenated at a line end', () => {
    const blocks = pdfBlocks([
      item('傅里叶级数把周期信号', 60, 100, 12, 120),
      item('分解为正弦分量', 60, 115, 12, 84),
      item('The transform is com-', 300, 300, 12, 120),
      item('putable in closed form.', 300, 315, 12, 120),
    ], viewport)
    expect(blocks.map(block => block.text)).toEqual(['傅里叶级数把周期信号分解为正弦分量', 'The transform is computable in closed form.'])
  })

  it('matches user-space widths to the viewport and excludes native vertical runs even with a horizontal matrix', () => {
    const items = [
      item('Important', 60, 100, 12, 100), item('note', 165, 100, 12, 30),
      item('縦書', 240, 100, 12, 36, { dir: 'ttb' }),
    ]
    const double = { width: 1200, height: 1600, transform: [2, 0, 0, -2, 0, 1600] }
    const blocks = pdfBlocks(items, double)
    expect(blocks.map(block => block.text)).toEqual(['Important note'])
    expect(blocks[0].width).toBeCloseTo(135 / 600)
    expect(blocks).toEqual(pdfBlocks(items, viewport))
  })

  it('separates table cells on one line and text of a different size', () => {
    const blocks = pdfBlocks([
      item('Input', 60, 100, 12, 40),
      item('Output', 300, 100, 12, 50),
      item('Small print below', 60, 112, 7, 70),
    ], viewport)
    expect(blocks.map(block => block.text)).toEqual(['Input', 'Output', 'Small print below'])
  })
})

describe('block colours on the page bitmap', () => {
  function image(width, height, paint) {
    const data = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) data.set([...paint(x, y), 255], (y * width + x) * 4)
    }
    return { data, width, height }
  }

  it('takes the surrounding colour as the backdrop and the strongest strokes as the text colour', () => {
    const paint = blockPaint(image(40, 20, (x, y) => (x > 10 && x < 30 && y > 6 && y < 14 ? [200, 20, 20] : [250, 245, 240])))
    expect(paint).toEqual({ background: 'rgb(250, 245, 240)', color: 'rgb(200, 20, 20)', busy: false })
  })

  it('marks a varied background as busy, but not a solid one with a rule along one side', () => {
    const gradient = blockPaint(image(40, 20, x => [x * 6, x * 6, x * 6]))
    expect(gradient.busy).toBe(true)
    const ruled = blockPaint(image(40, 20, (_x, y) => (y >= 18 ? [200, 40, 160] : [255, 255, 255])))
    expect(ruled).toMatchObject({ background: 'rgb(255, 255, 255)', busy: false })
  })

  it('picks a readable text colour when no strokes are found', () => {
    expect(blockPaint(image(20, 10, () => [20, 30, 40])).color).toBe('rgb(245, 245, 245)')
  })
})

describe('shrinkToFit', () => {
  it('shrinks until the text fits, never below the minimum', () => {
    let scale = 1
    const result = shrinkToFit({ measure: () => 100 * scale * scale, limit: 49, apply: (value) => { scale = value } })
    expect(result).toBeLessThan(0.71)
    expect(100 * result * result).toBeLessThanOrEqual(50)
    expect(shrinkToFit({ measure: () => 1000, limit: 10, apply: () => {} })).toBe(0.5)
    expect(shrinkToFit({ measure: () => 5, limit: 10, apply: () => {} })).toBe(1)
  })
})

describe('two-column layout', () => {
  it('halves the 100% width and places the translation column beside the original', () => {
    expect(pairedBase(1016)).toBe(500)
    const column = pairColumn(stackPages([1.5, 1.5], 300))
    expect(column.width).toBe(600 + COLUMN_GAP)
    expect(column.twins[1]).toEqual({ ...column.pages[1], left: 300 + COLUMN_GAP })
    const placed = placeColumn(column, { width: 1000, height: 600 })
    expect(placed.twins[0].left).toBe(placed.pages[0].left + 300 + COLUMN_GAP)
    expect(placed.twins[0].top).toBe(placed.pages[0].top)
    expect(pageRows(placed.pages, placed.twins)[0]).toEqual({ ...placed.pages[0], width: 600 + COLUMN_GAP })
    expect(pageRows(placed.pages, undefined)).toBe(placed.pages)
  })
})

function officeDocument() {
  const container = document.createElement('div')
  container.innerHTML = `
    <div class="pptx-preview-slide-wrapper">
      <p><span style="margin-right: 10px;">●</span><span style="word-break: break-word;">Signals </span><span style="word-break: break-word;">and systems</span></p>
      <p><span style="word-break: break-word;">x² + y²</span></p>
    </div>
    <div class="pptx-preview-slide-wrapper"><p><span style="word-break: break-word;">Second slide</span></p></div>`
  document.body.append(container)
  const pagesOf = root => [...root.querySelectorAll('.pptx-preview-slide-wrapper')]
  return { kind: 'pptx', container, pagesOf, page: n => pagesOf(container)[n - 1] ?? null }
}

describe('Office translation copy', () => {
  it('reads paragraphs without their bullets and writes translations into the copy only', () => {
    const office = officeDocument()
    const view = new OfficeTranslation(office)
    expect(view.texts(1)).toEqual(['Signals and systems', 'x² + y²'])
    view.apply(1, ['信号与系统', null])
    const translated = view.pages[0].querySelectorAll('p')
    expect(translated[0].textContent).toBe('●信号与系统')
    expect(translated[1].textContent).toBe('x² + y²')
    expect(paragraphText(office.page(1).querySelector('p'))).toBe('Signals and systems')
    expect(view.pages[1].dataset).toMatchObject({ quoteRoot: '', quoteKind: 'page', quotePage: '2', quoteLayer: 'translation' })
    view.destroy()
    office.container.remove()
  })
})

function markdownDocument() {
  const container = document.createElement('div')
  container.className = 'office-document office-md markdown'
  container.innerHTML = `
    <section class="md-unit">
      <h1 id="md-title">Fourier <em>Series</em></h1>
      <p id="md-intro">Signals and systems are <strong>important</strong> for <a href="#md-next" id="md-analysis">analysis</a>.</p>
      <ul>
        <li>Compact item</li>
        <li><p>Loose item</p><ul><li>Parent<ul><li>Nested item</li></ul></li></ul></li>
      </ul>
      <blockquote><p>Quoted text</p></blockquote>
      <table>
        <thead><tr><th>Input</th><th>Output</th></tr></thead>
        <tbody><tr><td>Voltage</td><td><p>Current cell</p></td></tr></tbody>
      </table>
      <pre><code>const x = 1</code></pre>
      <p id="md-inline">Inline <code>code()</code> and <span class="katex"><span class="katex-mathml"><math><mi>x</mi></math></span></span> formula <img src="chart.png" alt="chart"></p>
      <p id="md-only">Only <span class="katex"><math><mi>y</mi></math></span> formula</p>
    </section>
    <section class="md-unit"><h2>Second section</h2></section>`
  document.body.append(container)
  return new MarkdownDocument(container, [{}, {}], [])
}

/** 节里自己这一层可见的文本节点（不含代码 / 公式 / 图片等结构）。 */
const ownText = element => [...element.childNodes]
  .filter(node => node.nodeType === 3)
  .map(node => node.data)
  .join('')

const MARKDOWN_SOURCE = [
  'Fourier',
  'Series',
  'Signals and systems are',
  'important',
  'for',
  'analysis',
  '.',
  'Compact item',
  'Loose item',
  'Parent',
  'Nested item',
  'Quoted text',
  'Input',
  'Output',
  'Voltage',
  'Current cell',
  'Inline',
  'and',
  'formula',
  'Only',
  'formula',
]
const MARKDOWN_PAGE_ONE = [
  '傅里叶',
  '级数',
  '信号与系统是',
  '重要',
  '对于',
  '分析',
  '。',
  '紧凑项目',
  '松散项目',
  '父项目',
  '嵌套项目',
  '引用文字',
  '输入',
  '输出',
  '电压',
  '电流单元',
  '行内',
  '与',
  '公式',
  '仅',
  '公式',
]
/** 可见文字（空白折叠）与某元素自己这一层的文字（不含代码 / 公式 / 图片等结构）。 */
const shown = element => element.textContent.replace(/\s+/g, ' ').trim()
const ownShown = element => ownText(element).replace(/\s+/g, ' ').trim()

describe('Markdown translation copy', () => {
  it('covers headings, compact and loose nested lists, table cells, quotes and body text without translating a parent twice', () => {
    const office = markdownDocument()
    const view = new OfficeTranslation(office)
    const texts = view.texts(1)
    expect(texts).toEqual(MARKDOWN_SOURCE)
    // 松散列表的 li 与它的 p、带子列表的 li 与子列表：父子各只出现一次，没有拼接重复。
    expect(texts.filter(text => text === 'Loose item')).toHaveLength(1)
    expect(texts.filter(text => text === 'Parent')).toHaveLength(1)
    expect(texts.filter(text => text === 'Nested item')).toHaveLength(1)
    expect(texts.join('|')).not.toContain('Loose itemNested')
    expect(view.texts(2)).toEqual(['Second section'])
    view.destroy()
    office.container.remove()
  })

  it('resolves custom heading IDs within the translated column and leaves local file links inert', async () => {
    const source = '[Next](#custom) [Local](other.md)\n\n# Destination {#custom}'
    const office = await MarkdownDocument.render({ arrayBuffer: async () => new TextEncoder().encode(source).buffer })
    const view = new OfficeTranslation(office)
    try {
      view.apply(2, ['终点'])
      const destinations = []
      view.container.addEventListener('deckrush-anchor', event => destinations.push(event.detail.target))
      for (const link of view.container.querySelectorAll('a')) {
        const click = new MouseEvent('click', { bubbles: true, cancelable: true })
        link.dispatchEvent(click)
        expect(click.defaultPrevented).toBe(true)
      }
      expect(destinations).toEqual([view.pages[1].querySelector('h1')])
      expect(destinations[0].textContent).toBe('终点')
      expect(office.page(2).querySelector('h1').textContent).toBe('Destination')
    } finally {
      view.destroy()
      office.destroy()
    }
  })

  it('writes translations into the copy while keeping links, anchors, emphasis, images, code and formulas intact', () => {
    const office = markdownDocument()
    const original = office.container.innerHTML
    const view = new OfficeTranslation(office)
    view.apply(1, MARKDOWN_PAGE_ONE)
    const copy = view.pages[0]

    expect(shown(copy.querySelector('h1'))).toBe('傅里叶 级数')
    expect(copy.querySelector('#md-title').id).toBe('md-title')
    expect(shown(copy.querySelector('#md-intro'))).toBe('信号与系统是 重要 对于 分析。')
    expect(copy.querySelectorAll('li')[0].textContent).toBe('紧凑项目')
    expect(copy.querySelector('ul li p').textContent).toBe('松散项目')
    expect(ownShown(copy.querySelector('ul li ul li'))).toBe('父项目')
    expect(ownShown(copy.querySelector('ul li ul li ul li'))).toBe('嵌套项目')
    expect(copy.querySelector('blockquote').textContent).toBe('引用文字')
    expect([...copy.querySelectorAll('th')].map(cell => cell.textContent)).toEqual(['输入', '输出'])
    expect([...copy.querySelectorAll('td')].map(cell => cell.textContent)).toEqual(['电压', '电流单元'])
    expect(ownShown(copy.querySelector('#md-inline'))).toBe('行内 与 公式')
    expect(ownShown(copy.querySelector('#md-only'))).toBe('仅 公式')

    // 行内结构与公式 / 代码 / 图片都还在副本里，链接标签与强调文字都在自己的元素内翻译。
    const intro = copy.querySelector('#md-intro')
    expect(intro.querySelector('strong')).not.toBeNull()
    expect(intro.querySelector('strong').textContent).toBe('重要')
    const link = intro.querySelector('a')
    expect(link.id).toBe('md-analysis')
    expect(link.getAttribute('href')).toBe('#md-next')
    expect(link.textContent).toBe('分析')
    expect(copy.querySelector('#md-inline code').textContent).toBe('code()')
    expect(copy.querySelector('#md-inline .katex math').textContent).toBe('x')
    expect(copy.querySelector('#md-inline img').getAttribute('src')).toBe('chart.png')
    expect(copy.querySelector('#md-only math').textContent).toBe('y')
    expect(copy.querySelector('pre code').textContent).toBe('const x = 1')
    expect(copy.dataset).toMatchObject({ quoteRoot: '', quoteKind: 'page', quotePage: '1', quoteLayer: 'translation' })

    // 原件始终不动。
    expect(office.container.innerHTML).toBe(original)
    expect(office.page(1).querySelector('h1').textContent).toBe('Fourier Series')
    // texts 仍取原文，重复翻译不会把译文再送去翻译。
    expect(view.texts(1)).toEqual(MARKDOWN_SOURCE)
    view.destroy()
    office.container.remove()
  })

  it('re-applying a page replaces the earlier translation instead of accumulating it or damaging the structure', () => {
    const office = markdownDocument()
    const original = office.container.innerHTML
    const view = new OfficeTranslation(office)
    view.apply(1, MARKDOWN_PAGE_ONE)
    const first = view.pages[0].innerHTML
    view.apply(1, MARKDOWN_PAGE_ONE)
    expect(view.pages[0].innerHTML).toBe(first)

    const again = MARKDOWN_PAGE_ONE.map(text => `再译:${text}`)
    view.apply(1, again)
    const intro = view.pages[0].querySelector('#md-intro')
    expect(shown(intro)).toBe('再译:信号与系统是 再译:重要 再译:对于 再译:分析再译:。')
    expect(intro.textContent.split('再译:')).toHaveLength(6)
    expect(intro.querySelector('strong').textContent).toBe('再译:重要')
    expect(intro.querySelector('a').textContent).toBe('再译:分析')
    expect(intro.querySelector('a').getAttribute('href')).toBe('#md-next')
    expect(view.pages[0].querySelector('#md-inline .katex math').textContent).toBe('x')
    expect(view.pages[0].querySelector('pre code').textContent).toBe('const x = 1')
    expect(office.container.innerHTML).toBe(original)

    // 补译缺失块时传 null 的块保持上一次的译文。
    const partial = MARKDOWN_PAGE_ONE.map(() => null)
    partial[2] = '再次:信号与系统'
    view.apply(1, partial)
    expect(shown(view.pages[0].querySelector('h1'))).toBe('再译:傅里叶 再译:级数')
    expect(shown(view.pages[0].querySelector('#md-intro'))).toBe('再次:信号与系统 再译:重要 再译:对于 再译:分析再译:。')
    view.destroy()
    office.container.remove()
  })
})

describe('browser translation fallback', () => {
  it('keeps before and after successes when detection, availability, creation or one translation rejects', async () => {
    const detector = {
      async detect(text) {
        if (text === 'unknown') throw new Error('detection failed')
        return [{ detectedLanguage: text.split(':')[0] }]
      },
      destroy: vi.fn(),
    }
    const pair = {
      async translate(text) {
        if (text === 'fr:bad') throw new Error('untranslatable block')
        return text === 'fr:bonjour' ? 'hello' : 'thanks'
      },
      destroy: vi.fn(),
    }
    const create = vi.fn(async ({ sourceLanguage }) => {
      if (sourceLanguage === 'de') throw new Error('language pack download failed')
      return pair
    })
    vi.stubGlobal('LanguageDetector', { create: async () => detector })
    vi.stubGlobal('Translator', {
      async availability({ sourceLanguage }) {
        if (sourceLanguage === 'it') throw new Error('language pair unavailable')
        return 'available'
      },
      create,
    })
    try {
      const result = await builtinTranslate(['fr:bonjour', 'unknown', 'it:ciao', 'de:hallo', 'de:danke', 'fr:bad', 'fr:merci'],
        { source: 'auto', target: 'en' })
      expect(result).toEqual(['hello', null, null, null, null, null, 'thanks'])
      expect(create).toHaveBeenCalledTimes(2)
      expect(pair.destroy).toHaveBeenCalledOnce()
      expect(detector.destroy).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('propagates the original cancellation reason even on the last block and releases the language pair', async () => {
    const controller = new AbortController()
    const reason = new Error('closed lesson')
    const pair = {
      async translate() {
        controller.abort(reason)
        throw new Error('translator interrupted')
      },
      destroy: vi.fn(),
    }
    vi.stubGlobal('Translator', { availability: async () => 'available', create: async () => pair })
    try {
      await expect(builtinTranslate(['Bonjour'], { source: 'fr', target: 'en', signal: controller.signal })).rejects.toBe(reason)
      expect(pair.destroy).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('detects each missing block, reuses a language pair and leaves unidentified or unavailable blocks retryable', async () => {
    const english = 'English text '.repeat(180)
    const languages = new Map([[english, 'en'], ['Bonjour', 'fr'], ['Inconnu', 'und'], ['Merci', 'fr'], ['Hola', 'es']])
    const detector = { detect: async text => [{ detectedLanguage: languages.get(text) }], destroy: vi.fn() }
    const pair = { translate: async text => text === 'Bonjour' ? 'Hello' : 'Thanks', destroy: vi.fn() }
    const create = vi.fn(async () => pair)
    vi.stubGlobal('LanguageDetector', { create: async () => detector })
    vi.stubGlobal('Translator', { availability: async ({ sourceLanguage }) => sourceLanguage === 'fr' ? 'available' : 'unavailable', create })
    try {
      const result = await builtinTranslate([...languages.keys()], { source: 'auto', target: 'en' })
      expect(result).toEqual([english, 'Hello', null, 'Thanks', null])
      expect(create).toHaveBeenCalledTimes(1)
      expect(pair.destroy).toHaveBeenCalledOnce()
      expect(detector.destroy).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

/** 假 PDF：每页的文本块由 items(page) 给出。 */
function fakePdf(items, numPages = 3) {
  return {
    numPages,
    getPage: async pageNumber => ({
      getTextContent: async () => ({ items: items(pageNumber) }),
      getViewport: () => viewport,
    }),
  }
}

const englishPage = page => [item(`Page ${page} title`, 60, 60, 24, 200), item('12', 560, 780, 10, 12)]

/** 网关的成功应答：每个请求块都译出，页面完整。 */
function translated(body, prefix = '译:') {
  return {
    complete: true,
    blocks: body.blocks.map(({ id, text }) => ({ id, status: 'translated', text: `${prefix}${text}` })),
  }
}

function translator(options = {}) {
  const translate = options.translate ?? vi.fn(async (_session, body) => translated(body))
  const fallback = options.fallback ?? vi.fn(async () => { throw new Error('unavailable') })
  const instance = new PreviewTranslator({ sessionId: 's1', document: { kind: 'pdf', pdf: fakePdf(options.items ?? englishPage) }, translate, fallback })
  instance.configure({ source: 'auto', target: 'zh-Hans' })
  return { instance, translate, fallback }
}

/** 一页三个块，中间的数字不需要翻译：请求会跳过它，ID 因此有间隙（b0、b2）。 */
const spacedPage = page => [
  item(`First heading of page ${page}`, 60, 60, 24, 200),
  item('12', 560, 780, 10, 12),
  item(`Second heading of page ${page}`, 60, 120, 18, 200),
]

describe('PreviewTranslator', () => {
  it.each(['pptx', 'docx', 'md'])('reverts browser text and fitted fonts on a model-confirmed original in %s, without losing other translations', async kind => {
    const container = document.createElement('div')
    const heading = kind === 'pptx'
      ? '<span style="margin-right: 10px">●</span><strong>First  </strong><em>heading</em>'
      : `<strong>First  heading</strong>${kind === 'md' ? '<code>fixed</code>' : '<math><mi>x</mi></math>'}`
    container.innerHTML = `<section class="md-unit"><p>${heading}</p><p>Second paragraph to translate</p></section>`
    const page = container.firstElementChild
    if (kind !== 'pptx') page.querySelector('strong').firstChild.splitText(7)
    const source = kind === 'md' ? page : page.firstElementChild
    source.style.setProperty('font-size', '20px', 'important')
    source.style.height = '20px'
    source.querySelector('strong').style.color = 'red'
    document.body.append(container)
    const office = kind === 'md' ? new MarkdownDocument(container, [{ start: 0, end: 1 }], [page.textContent]) : {
      kind, container, pageCount: 1, page: () => page, pagesOf: root => [root.firstElementChild], pageText: () => page.textContent,
    }
    const translate = vi.fn().mockResolvedValueOnce({ complete: false, blocks: [] }).mockResolvedValueOnce({
      complete: true, blocks: [
        { id: 'b0', status: 'unchanged', text: 'First heading' },
        { id: 'b1', status: 'translated', text: '第二段' },
      ],
    })
    const fallback = vi.fn(async () => ['浏览器首次译文', null])
    const instance = new PreviewTranslator({ sessionId: 'lesson', document: { kind, office }, translate, fallback })
    try {
      instance.configure({ source: 'en', target: 'zh-Hans' })
      await instance.check()
      instance.setEnabled(true)
      const view = instance.getSnapshot().view
      view.attach(document.body)
      const copy = view.pages[0], first = copy.firstElementChild
      const target = kind === 'md' ? copy : first
      const strong = first.querySelector('strong')
      const originalNodes = [...strong.childNodes].map(node => node.data)
      // jsdom has no layout: the browser result overflows, while source and accepted result fit.
      if (kind === 'md') target.style.height = '120px'
      else {
        Object.defineProperty(source, 'offsetHeight', { value: 20 })
        Object.defineProperty(target, 'offsetHeight', { get: () => strong.textContent.includes('浏览器') ? 120 : 20 })
      }
      instance.request([1])
      await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('error'))
      expect(fallback.mock.calls[0][0]).toEqual(['First heading', 'Second paragraph to translate'])
      expect(strong.textContent).toBe('浏览器首次译文')
      expect(parseFloat(target.style.fontSize)).toBeLessThan(20)
      view.apply(1, [null, null])
      expect(strong.textContent).toBe('浏览器首次译文')
      if (kind === 'md') target.style.height = '20px'
      instance.retry(1)
      await instance.settle()
      expect(instance.getSnapshot().pages.get(1)).toMatchObject({ status: 'done', texts: [null, '第二段'] })
      expect(first.textContent).toBe(page.firstElementChild.textContent)
      expect([...strong.childNodes].map(node => node.data)).toEqual(originalNodes)
      expect(strong.style.color).toBe('red')
      expect(strong.style.fontSize).toBe('')
      expect(target.style.fontSize).toBe('20px')
      expect(target.style.getPropertyPriority('font-size')).toBe('important')
      expect(copy.lastElementChild.textContent).toBe('第二段')
      if (kind === 'md') target.style.height = '120px'
      view.apply(1, ['浏览器再次译文', null])
      expect(strong.textContent).toBe('浏览器再次译文')
      expect(parseFloat(target.style.fontSize)).toBeLessThan(20)
      expect(copy.lastElementChild.textContent).toBe('第二段')
      view.apply(1, [null, null], { fullPage: true })
      expect(target.style.fontSize).toBe('20px')
      expect(copy.textContent).toBe(page.textContent)
      expect(view.texts(1)).toEqual(['First heading', 'Second paragraph to translate'])
    } finally {
      instance.destroy()
      container.remove()
    }
  })

  it.each(['docx', 'md'])('restores a rejected fallback even if another piece in that %s paragraph is pending', async kind => {
    const container = document.createElement('div')
    const text = 'BrandName $x$ translate this explanation'
    container.innerHTML = `<section class="md-unit"><p>${text}</p></section>`
    const page = container.firstElementChild
    const office = kind === 'md' ? new MarkdownDocument(container, [{ start: 0, end: 1 }], [text]) : {
      kind, container, pageCount: 1, page: () => page, pagesOf: root => [root.firstElementChild], pageText: () => text,
    }
    const translate = vi.fn().mockResolvedValueOnce({ complete: false, blocks: [] })
      .mockImplementationOnce(async (_id, body) => ({ complete: false, blocks: [{ ...body.blocks[0], status: 'unchanged' }] }))
      .mockImplementationOnce(async (_id, body) => ({ complete: true, blocks: [
        { ...body.blocks[0], status: 'unchanged' }, { id: body.blocks[1].id, status: 'translated', text: '解释' },
      ] }))
    const fallback = vi.fn().mockResolvedValueOnce(['已否决的翻译', null]).mockResolvedValueOnce([null])
    const instance = new PreviewTranslator({ sessionId: 'course', document: { kind, office }, translate, fallback })
    try {
      instance.configure({ source: 'en', target: 'zh-Hans' })
      await instance.check()
      instance.setEnabled(true)
      const copy = instance.getSnapshot().view.pages[0]
      instance.request([1])
      await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('error'))
      expect(copy.textContent).toBe('已否决的翻译 $x$ translate this explanation')
      instance.retry(1)
      await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('error'))
      expect(copy.textContent).toBe(text)
      expect(fallback.mock.calls[1][0]).toEqual(['translate this explanation'])
      instance.retry(1)
      await instance.settle()
      expect(copy.textContent).toBe('BrandName $x$ 解释')
      expect(page.textContent).toBe(text)
    } finally { instance.destroy() }
  })

  it.each([['zh-Hant', '電腦與網路課程介紹'], ['ja', '情報処理技術者試験']])('translates Han-only blocks from %s into simplified Chinese', async (source, title) => {
    const { instance, translate } = translator({ items: () => [item(title, 60, 60)] })
    instance.configure({ source, target: 'zh-Hans' })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await instance.settle()
    expect(translate.mock.calls[0][1]).toMatchObject({ source, blocks: [{ id: 'b0', text: title }] })
    expect(instance.getSnapshot().pages.get(1).texts).toEqual([`译:${title}`])
  })

  it('does not publish idle snapshots or clear partial translations while both slots are occupied', async () => {
    const gate = Promise.withResolvers()
    const translate = vi.fn(async (_session, body) => {
      if (body.page !== 1) await gate.promise
      return translated(body)
    }).mockResolvedValueOnce({
      complete: false, error: 'partial', blocks: [{ id: 'b0', status: 'translated', text: '第一项' }, { id: 'b2', status: 'failed' }],
    })
    const { instance } = translator({ items: spacedPage, translate })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('error'))
    instance.request([2, 3, 1])
    instance.retry(1)
    const published = vi.fn()
    instance.subscribe(published)
    instance.request([1, 2, 3])
    expect(published).not.toHaveBeenCalled()
    expect(instance.getSnapshot().pages.get(1)).toMatchObject({ status: 'loading', texts: ['第一项', null, null] })
    instance.request([2, 3])
    expect(instance.getSnapshot().pages.get(1)).toMatchObject({ status: 'error', texts: ['第一项', null, null] })
    instance.retry(1)
    gate.resolve()
    await vi.waitFor(() => expect(instance.getSnapshot().busy).toBe(false))
    expect(instance.getSnapshot().pages.get(1).texts[2]).toBe('译:Second heading of page 1')
    published.mockClear()
    instance.request([1, 2, 3])
    expect(published).not.toHaveBeenCalled()
    expect(translate).toHaveBeenCalledTimes(4)
  })

  it('only offers translation for a courseware with enough text', async () => {
    const scanned = translator({ items: () => [] }).instance
    await scanned.check()
    expect(scanned.getSnapshot().available).toBe(false)
    scanned.setEnabled(true)
    expect(scanned.getSnapshot().enabled).toBe(false)

    const vertical = translator({ items: () => [item('Vertical type only', 20, 50, 12, 110, { dir: 'ttb' })] }).instance
    await vertical.check()
    expect(vertical.getSnapshot().available).toBe(false)

    const { instance } = translator()
    await instance.check()
    expect(instance.getSnapshot().available).toBe(true)
  })

  it('translates the requested pages through the server, leaving blocks without letters as they are', async () => {
    const { instance, translate, fallback } = translator()
    await instance.check()
    instance.setEnabled(true)
    instance.request([2])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(2)?.status).toBe('done'))
    expect(translate).toHaveBeenCalledWith(
      's1',
      { page: 2, source: 'auto', target: 'zh-Hans', blocks: [{ id: 'b0', text: 'Page 2 title' }] },
      expect.any(AbortSignal),
    )
    expect(instance.getSnapshot().pages.get(2)).toMatchObject({
      engine: 'gateway',
      texts: ['译:Page 2 title', null],
      blockStates: {
        b0: { id: 'b0', status: 'translated', text: '译:Page 2 title' },
        b1: { id: 'b1', status: 'unchanged' },
      },
    })
    expect(instance.getSnapshot().pages.get(2).blocks).toHaveLength(2)
    expect(fallback).not.toHaveBeenCalled()
    expect(instance.getSnapshot().busy).toBe(false)
  })

  it('falls back to the browser translator when the server fails, and reports the server error when both fail', async () => {
    const translate = vi.fn(async () => { throw new Error('翻译失败，请稍后重试。') })
    const fallback = vi.fn(async texts => texts.map(text => `本机:${text}`))
    const { instance } = translator({ translate, fallback })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('done'))
    expect(instance.getSnapshot().pages.get(1)).toMatchObject({ engine: 'browser', texts: ['本机:Page 1 title', null] })
    expect(fallback).toHaveBeenCalledWith(['Page 1 title'], expect.objectContaining({ source: 'auto', target: 'zh-Hans' }))

    fallback.mockRejectedValueOnce(new Error('unavailable'))
    instance.request([3])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(3)?.status).toBe('error'))
    expect(instance.getSnapshot().pages.get(3).error).toBe('翻译失败，请稍后重试。')
    instance.retry(3)
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(3)?.status).toBe('done'))
  })

  it.each([
    ['cells', ['Input', 'Output', ...Array(10_000).fill('纯汉字')], 10_000],
    ['characters', [...Array(75).fill('a'.repeat(4_000)), 'tail'], 75],
  ])('translates oversized %s in bounded pieces, keeping the exact page identity and retry state', async (_kind, texts, boundary) => {
    vi.stubGlobal('crypto', webcrypto)
    try {
      const { instance, translate, fallback } = translator()
      instance.blocks = async () => texts.map(text => ({ text }))
      translate.mockImplementationOnce(async (_id, body) => translated(body)).mockRejectedValueOnce(new Error('late failure'))
      await instance.check()
      instance.setEnabled(true)
      instance.request([1])
      await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('error'))
      const [first, last] = translate.mock.calls.map(call => call[1])
      expect(first.blocks).toHaveLength(boundary)
      expect(last.blocks.map(block => block.text)).toEqual(texts.slice(boundary))
      expect(first.fragment).toEqual({ index: 0, pageHash: expect.stringMatching(/^[a-f0-9]{64}$/) })
      expect(last.fragment).toEqual({ index: 1, pageHash: first.fragment.pageHash })
      expect(fallback.mock.calls[0][0]).toEqual(texts.slice(boundary))
      expect(instance.getSnapshot().pages.get(1).texts[0]).toBe(`译:${texts[0]}`)
      instance.retry(1)
      await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('done'))
      expect(translate.mock.calls.slice(2).map(call => call[1].fragment)).toEqual([first.fragment, last.fragment])
      expect(instance.getSnapshot().pages.get(1).texts.at(-1)).toBe(`译:${texts.at(-1)}`)
      const revised = [...texts.slice(0, -1), 'updated']
      instance.blocks = async () => revised.map(text => ({ text }))
      instance.request([2])
      await vi.waitFor(() => expect(instance.getSnapshot().pages.get(2)?.status).toBe('done'))
      expect(translate.mock.calls[4][1].fragment.pageHash).not.toBe(first.fragment.pageHash)
      instance.destroy()
    } finally { vi.unstubAllGlobals() }
  })

  it('keeps the blocks translated before a partial failure while retrying the whole page for the server', async () => {
    let releaseRetry
    const retryGate = new Promise(resolve => { releaseRetry = resolve })
    const translate = vi.fn()
      .mockImplementationOnce(async () => ({
        complete: false,
        error: '部分内容翻译失败，请稍后重试。',
        blocks: [
          { id: 'b0', status: 'translated', text: '译:First heading of page 1' },
          { id: 'b2', status: 'missing' },
        ],
      }))
      .mockImplementationOnce(async (_session, body) => {
        // HTTP 仍提交本页完整的 {id,text} 数组，后端用整页原文校验 source_hash，只把 missing 块送给模型。
        expect(body.blocks).toEqual([
          { id: 'b0', text: 'First heading of page 1' },
          { id: 'b2', text: 'Second heading of page 1' },
        ])
        await retryGate
        return {
          complete: true,
          blocks: [
            { id: 'b0', status: 'translated', text: '译:First heading of page 1' },
            { id: 'b2', status: 'translated', text: '补:Second heading of page 1' },
          ],
        }
      })
    const fallback = vi.fn(async () => { throw new Error('unavailable') })
    const { instance } = translator({ translate, fallback, items: spacedPage })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('error'))
    expect(instance.getSnapshot().pages.get(1)).toMatchObject({
      status: 'error',
      texts: ['译:First heading of page 1', null, null],
      error: '部分内容翻译失败，请稍后重试。',
    })
    expect(instance.getSnapshot().pages.get(1).blockStates).toMatchObject({
      b0: { id: 'b0', status: 'translated', text: '译:First heading of page 1' },
      b1: { id: 'b1', status: 'unchanged' },
      b2: { id: 'b2', status: 'missing' },
    })
    // 浏览器兜底只拿未完成的块，不重复翻译已经成功的块。
    expect(fallback.mock.calls[0][0]).toEqual(['Second heading of page 1'])

    instance.retry(1)
    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(2))
    // 重试进行中仍显示已经拿到的 b0 译文。
    expect(instance.getSnapshot().pages.get(1)).toMatchObject({
      status: 'loading',
      texts: ['译:First heading of page 1', null, null],
    })
    releaseRetry()
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('done'))
    const page = instance.getSnapshot().pages.get(1)
    expect(page.texts).toEqual(['译:First heading of page 1', null, '补:Second heading of page 1'])
    expect(page.blockStates).toMatchObject({
      b0: { id: 'b0', status: 'translated', text: '译:First heading of page 1' },
      b1: { id: 'b1', status: 'unchanged' },
      b2: { id: 'b2', status: 'translated', text: '补:Second heading of page 1' },
    })
    expect(page.error).toBeUndefined()
  })

  it('falls back only for the blocks the gateway left unfinished and marks the page mixed', async () => {
    const translate = vi.fn(async (_session, body) => ({
      complete: false,
      error: '部分内容翻译失败，请稍后重试。',
      blocks: body.blocks.map(({ id, text }) => (id === 'b0'
        ? { id, status: 'translated', text: '译:First heading of page 1' }
        : { id, status: 'failed' })),
    }))
    const fallback = vi.fn(async texts => texts.map(text => `本机:${text}`))
    const { instance } = translator({ translate, fallback, items: spacedPage })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('done'))
    expect(fallback.mock.calls[0][0]).toEqual(['Second heading of page 1'])
    expect(instance.getSnapshot().pages.get(1)).toMatchObject({
      status: 'done',
      engine: 'mixed',
      texts: ['译:First heading of page 1', null, '本机:Second heading of page 1'],
    })
    expect(instance.getSnapshot().pages.get(1).blockStates).toMatchObject({
      b0: { id: 'b0', status: 'translated', text: '译:First heading of page 1' },
      b1: { id: 'b1', status: 'unchanged' },
      b2: { id: 'b2', status: 'translated', text: '本机:Second heading of page 1' },
    })
  })

  it('retains a browser-only translation when retrying another language that could not be detected', async () => {
    const translate = vi.fn(async (_session, body) => ({
      complete: false, blocks: body.blocks.map(({ id }) => ({ id, status: 'missing' })),
    }))
    const fallback = vi.fn().mockResolvedValueOnce(['第一项', null]).mockResolvedValueOnce(['第二项'])
    const { instance } = translator({ items: spacedPage, translate, fallback })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('error'))
    expect(instance.getSnapshot().pages.get(1).texts).toEqual(['第一项', null, null])
    instance.retry(1)
    await instance.settle()
    expect(fallback.mock.calls[1][0]).toEqual(['Second heading of page 1'])
    expect(instance.getSnapshot().pages.get(1)).toMatchObject({ status: 'done', engine: 'browser', texts: ['第一项', null, '第二项'] })
  })

  it('drops queued pages the view has moved away from and never writes back results of old settings', async () => {
    const gates = []
    const translate = vi.fn((_session, body) => new Promise((resolve) => { gates.push(() => resolve(translated(body))) }))
    const { instance } = translator({ translate, items: page => [item(`Heading of page ${page}`, 60, 60)] })
    Object.assign(instance.document.pdf, { numPages: 6 })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1, 2, 3, 4])
    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(2))
    instance.request([5, 1])
    expect([...instance.getSnapshot().pages.keys()].sort()).toEqual([1, 2, 5])
    gates.splice(0).forEach(open => open())
    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(3))
    expect(translate.mock.calls.map(([, body]) => body.page)).toEqual([1, 2, 5])

    // 换目标语言：进行中的第 5 页结果作废。
    instance.configure({ source: 'auto', target: 'ja' })
    gates.splice(0).forEach(open => open())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(instance.getSnapshot().pages.size).toBe(0)
  })

  it('keeps finished pages while hidden and shows them again without new requests', async () => {
    const { instance, translate } = translator()
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('done'))
    instance.setEnabled(false)
    instance.setEnabled(true)
    instance.request([1])
    expect(instance.getSnapshot().pages.get(1).status).toBe('done')
    expect(translate).toHaveBeenCalledTimes(1)
  })

  it('finishes current translations without aborting or starting queued pages when leaving', async () => {
    const gates = []
    const signals = []
    const { instance, translate } = translator({ translate: vi.fn((_session, body, signal) => {
      signals.push(signal)
      return new Promise(resolve => gates.push(() => resolve(translated(body))))
    }) })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1, 2, 3])
    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(2))
    const settling = instance.settle()
    instance.request([1, 2, 3])
    expect(signals.every(signal => !signal.aborted)).toBe(true)
    gates.splice(0).forEach(resolve => resolve())
    await settling
    expect(translate).toHaveBeenCalledTimes(2)
    expect(instance.getSnapshot().pages.get(1).status).toBe('done')
    expect(instance.getSnapshot().pages.get(2).status).toBe('done')
    expect(instance.getSnapshot().pages.has(3)).toBe(false)
    instance.resume()
    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(3))
    gates.splice(0).forEach(resolve => resolve())
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(3).status).toBe('done'))
    instance.destroy()
  })
})

describe('formula protection', () => {
  it('protects explicit LaTeX delimiters and TeX commands, keeping the surrounding text intact', () => {
    expect(mathSpans('设 $x^2$ 为').map(span => span.text)).toEqual(['$x^2$'])
    expect(mathSpans('$$x^2$$')).toHaveLength(1)
    expect(mathSpans('行内 \\(a+b\\) 结束').map(span => span.text)).toEqual(['\\(a+b\\)'])
    expect(mathSpans('行间 \\[a^2+b^2\\] 结束').map(span => span.text)).toEqual(['\\[a^2+b^2\\]'])
    expect(mathSpans('由 \\frac{a}{b} 可得').map(span => span.text)).toEqual(['\\frac{a}{b}'])
    expect(mathSpans('\\alpha + \\beta').map(span => span.text)).toEqual(['\\alpha', '\\beta'])
    expect(mathSpans('令 a_{i} 与 x^{2}').map(span => span.text)).toEqual(['a_{i}', 'x^{2}'])
    expect(mathSpans('显示 \\[\nx=1\ny=2\n\\] 结束').map(span => span.text)).toEqual(['\\[\nx=1\ny=2\n\\]'])
    expect(mathSpans('$$\nx=1\n$$').map(span => span.text)).toEqual(['$$\nx=1\n$$'])
    expect(mathSpans('设 $α$ 为变量').map(span => span.text)).toEqual(['$α$'])
    expect(formulaSegments('设 $x^2$ 为')).toEqual([
      { math: false, text: '设 ' },
      { math: true, text: '$x^2$' },
      { math: false, text: ' 为' },
    ])
  })

  it('keeps a price in the surrounding prose and respects optional and spaced TeX arguments', () => {
    expect(formulaSegments('Pay $5 for lunch and solve $x$ today')).toEqual([
      { math: false, text: 'Pay $5 for lunch and solve ' },
      { math: true, text: '$x$' },
      { math: false, text: ' today' },
    ])
    const expressions = [
      String.raw`\sqrt[n]{x}`, String.raw`\sqrt [\frac{a}{b}] {x}^{2}`, String.raw`\frac {a} {b}`,
      String.raw`\xrightarrow[below]{above}`, String.raw`\cfrac[l] {a} {b}`,
    ]
    expect(mathSpans(`Use ${expressions.join(' and ')} {notes}`).map(span => span.text)).toEqual(expressions)
    expect(mathSpans('From $5 to $10, compute $a+b$').map(span => span.text)).toEqual(['$a+b$'])
    expect(mathSpans(String.raw`\alpha [notes] and \sqrt[broken`).map(span => span.text)).toEqual(['\\alpha', '\\sqrt'])
  })

  it('consumes bare and control-sequence arguments and only the declared environment options', () => {
    const expressions = [
      String.raw`\sqrt[3]x`, String.raw`\frac12`, String.raw`\frac x{y}`, String.raw`\frac{a} \beta`,
      String.raw`\sin^2`, String.raw`\log_{10}`, String.raw`\arctan ^{2}`, String.raw`\custom_{i}^2`,
      String.raw`\sqrt [n] \alpha_i`, String.raw`\hat θ`, String.raw`\sum_\alpha^{n}`,
      String.raw`\begin{array}{lr}`, String.raw`\begin {array} [t] {l@{\,}r}`, String.raw`\end{array}`,
      String.raw`\begin{alignedat}[t]{3}`, String.raw`\begin{tabular*}{10cm}[b]{cc}`,
    ]
    expect(mathSpans(`Use ${expressions.join(' and ')} today`).map(span => span.text)).toEqual(expressions)
    expect(formulaSegments(String.raw`\sqrt[3]xy`)).toEqual([
      { math: true, text: String.raw`\sqrt[3]x` }, { math: false, text: 'y' },
    ])
    const text = String.raw`Use \begin{matrix}{notes} and \begin{array}{lr}{more notes} before \sqrt tomorrow`
    expect(formulaSegments(text).filter(part => !part.math).map(part => part.text)).toEqual([
      'Use ', '{notes} and ', '{more notes} before ', ' tomorrow',
    ])
  })

  it('does not mistake currency, ordinary parentheses or unmatched delimiters for formulas', () => {
    expect(mathSpans('价格 $100 元')).toEqual([])
    expect(mathSpans('cost $5 and $10')).toEqual([])
    expect(mathSpans('$100$')).toEqual([])
    expect(mathSpans('单价 $x$ 与 $100')).toHaveLength(1)
    expect(mathSpans('普通 (a+b) 括号')).toEqual([])
    expect(mathSpans('落下 \\( 没闭合')).toEqual([])
    expect(mathSpans('C:\\Users\\lee')).toEqual([])
    expect(formulaSegments('只有文字')).toEqual([{ math: false, text: '只有文字' }])
  })

  it('recognises only high-confidence pure formulas', () => {
    expect(isPureFormula('x^2+y^2=1')).toBe(true)
    expect(isPureFormula('$x^2 + y^2 = 1$')).toBe(true)
    expect(isPureFormula('E=mc^2')).toBe(true)
    expect(isPureFormula('sin x = 0.5')).toBe(true)
    expect(isPureFormula('\\frac{a}{b}')).toBe(true)
    expect(isPureFormula('\\alpha + \\beta')).toBe(true)
    // 带自然语言说明、货币、句子标点或纯数字都不算。
    expect(isPureFormula('Find x when y = 2')).toBe(false)
    expect(isPureFormula('The value is $x^2$')).toBe(false)
    expect(isPureFormula('由 x^2+y^2=1 可知')).toBe(false)
    expect(isPureFormula('价格 $100 元')).toBe(false)
    expect(isPureFormula('3x + 1 = 0.')).toBe(true)
    expect(isPureFormula('Note: x=1')).toBe(false)
    expect(isPureFormula('2024')).toBe(false)
    expect(isPureFormula('a b c d')).toBe(false)
    for (const text of ['is x=1', 'at x=1', 'No 1', 'A-1', 'C++', 'ab=1', 'if x=1']) expect(isPureFormula(text), text).toBe(false)
    expect(isPureFormula('α²+β²=1')).toBe(true)
  })

  it('plans blocks: explicit math is always kept; pure formulas are only skipped when the setting is on', () => {
    const mixed = planFormula('设 $x$ 为未知数', { filterFormula: false })
    expect(mixed).toMatchObject({ keepOriginal: false, pure: false })
    expect(mixed.segments.map(segment => segment.text)).toEqual(['设 ', '$x$', ' 为未知数'])

    expect(planFormula('$x^2$').keepOriginal).toBe(true)
    expect(planFormula('x^2+y^2=1', { filterFormula: false }).keepOriginal).toBe(false)
    expect(planFormula('x^2+y^2=1', { filterFormula: true }).keepOriginal).toBe(true)
    expect(planFormula('由 x^2+y^2=1 可知', { filterFormula: true }).keepOriginal).toBe(false)
  })

  it('keeps structured Word formulas and their surrounding text in separate slots', () => {
    const container = document.createElement('div')
    container.innerHTML = '<section class="docx"><p>Before <math><mi>x</mi><mo>=</mo><mn>1</mn></math> after</p></section>'
    const original = container.innerHTML
    const pagesOf = root => [...root.querySelectorAll('section.docx')]
    const office = { kind: 'docx', container, pagesOf, page: n => pagesOf(container)[n - 1] }
    const view = new OfficeTranslation(office)
    expect(view.texts(1)).toEqual(['Before', 'after'])
    view.apply(1, ['之前', '之后'])
    expect(view.pages[0].querySelector('math').outerHTML).toBe('<math><mi>x</mi><mo>=</mo><mn>1</mn></math>')
    expect(view.pages[0].textContent).toBe('之前 x=1 之后')
    expect(container.innerHTML).toBe(original)
    view.destroy()
  })

  it('filters a pure formula split by Markdown superscripts but keeps explanatory prose', () => {
    const container = document.createElement('div')
    container.innerHTML = '<section class="md-unit"><p>x<sup>2+y</sup>2=1</p><p>Find x<sup>2</sup> in this example.</p></section>'
    const view = new OfficeTranslation(new MarkdownDocument(container, [{}], []))
    expect(view.texts(1, { filterFormula: true })).toEqual(['', '', '', 'Find x', '2', 'in this example.'])
    expect(view.texts(1, { filterFormula: false }).slice(0, 3)).toEqual(['x', '2+y', '2=1'])
    view.destroy()
  })
})

describe('formula-aware PreviewTranslator', () => {
  const formulaPage = () => [
    item('设 $x^2$ 为半径', 60, 60, 14, 160),
    item('Chapter one explains the idea', 60, 90, 14, 220),
  ]

  function formulaTranslator(options = {}) {
    const translate = options.translate ?? vi.fn(async (_session, body) => translated(body))
    const fallback = options.fallback ?? vi.fn(async () => { throw new Error('unavailable') })
    const instance = new PreviewTranslator({
      sessionId: 's1',
      document: { kind: 'pdf', pdf: fakePdf(options.items ?? formulaPage) },
      translate,
      fallback,
      formulaFilter: options.formulaFilter === true,
    })
    instance.configure({ source: 'auto', target: 'en', filterFormula: options.formulaFilter === true })
    return { instance, translate, fallback }
  }

  it('splits 4001-character prose without breaking a surrogate pair, formula, spaces or stable retry IDs', async () => {
    const first = 'a'.repeat(2999), second = `𐐀${'b'.repeat(1000)}`
    const text = `${first}${second} $x$ after`
    const translate = vi.fn(async (_session, body) => translated(body)).mockImplementationOnce(async (_session, body) => ({
      complete: false,
      blocks: translated(body).blocks.map((block, index) => index === 1 ? { id: block.id, status: 'failed' } : block),
    }))
    const { instance, fallback } = formulaTranslator({ items: () => [item(text, 60, 60)], translate })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('error'))
    const sent = translate.mock.calls[0][1].blocks
    expect(sent.map(block => block.text)).toEqual([first, second, 'after'])
    expect(new Set(sent.map(block => block.id)).size).toBe(3)
    expect(fallback.mock.calls[0][0]).toEqual([second])
    expect(instance.getSnapshot().pages.get(1).texts).toEqual([`译:${first}${second} $x$ 译:after`])
    instance.retry(1)
    await instance.settle()
    expect(translate.mock.calls[1][1].blocks).toEqual(sent)
    expect(instance.getSnapshot().pages.get(1).texts).toEqual([`译:${first}译:${second} $x$ 译:after`])
  })

  it('keeps token arguments and array specifications out of the model request and restores their exact spacing', async () => {
    const source = String.raw`Use \sqrt[3]x and \begin{array}{lr} today; evaluate \sin^2 x and \log_{10} y`
    const { instance, translate } = formulaTranslator({ items: () => [item(source, 60, 60)] })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await instance.settle()
    expect(translate.mock.calls[0][1].blocks.map(block => block.text)).toEqual(['Use', 'and', 'today; evaluate', 'x and', 'y'])
    expect(instance.getSnapshot().pages.get(1).texts).toEqual([
      String.raw`译:Use \sqrt[3]x 译:and \begin{array}{lr} 译:today; evaluate \sin^2 译:x and \log_{10} 译:y`,
    ])
  })

  it('translates only the text of a mixed block and keeps the formula exactly where it was', async () => {
    const { instance, translate } = formulaTranslator()
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('done'))
    expect(translate.mock.calls[0][1].blocks).toEqual([
      { id: 'b0s0', text: '设' },
      { id: 'b0s2', text: '为半径' },
      { id: 'b1', text: 'Chapter one explains the idea' },
    ])
    expect(instance.getSnapshot().pages.get(1).texts)
      .toEqual(['译:设 $x^2$ 译:为半径', '译:Chapter one explains the idea'])
  })

  it('skips pure formulas when the filter is on and reverts one already translated when it is turned on', async () => {
    const items = () => [item('x^2+y^2=1', 60, 60), item('Chapter one explains the idea', 60, 90)]
    const { instance, translate } = formulaTranslator({ items })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('done'))
    // 关闭（默认）：纯公式与说明文字一样送去翻译。
    expect(instance.getSnapshot().pages.get(1).texts)
      .toEqual(['译:x^2+y^2=1', '译:Chapter one explains the idea'])

    // 打开过滤：取消旧配置、清空已译页（纯公式立即回到原文），再按新计划翻译。
    instance.setFormulaFilter(true)
    expect(instance.getSnapshot().pages.size).toBe(0)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('done'))
    expect(translate).toHaveBeenCalledTimes(2)
    expect(translate.mock.calls[1][1].blocks).toEqual([{ id: 'b1', text: 'Chapter one explains the idea' }])
    expect(instance.getSnapshot().pages.get(1)).toMatchObject({
      texts: [null, '译:Chapter one explains the idea'],
      blockStates: {
        b0: { id: 'b0', status: 'unchanged' },
        b1: { id: 'b1', status: 'translated', text: '译:Chapter one explains the idea' },
      },
    })

    // 再关掉：恢复翻译整页（含纯公式），同样先清空。
    instance.setFormulaFilter(false)
    expect(instance.getSnapshot().pages.size).toBe(0)
    instance.request([1])
    await vi.waitFor(() => expect(instance.getSnapshot().pages.get(1)?.status).toBe('done'))
    expect(instance.getSnapshot().pages.get(1).texts)
      .toEqual(['译:x^2+y^2=1', '译:Chapter one explains the idea'])
  })

  it('drops in-flight results of the previous formula setting', async () => {
    const gates = []
    const translate = vi.fn((_session, body) => new Promise((resolve) => { gates.push(() => resolve(translated(body))) }))
    const instance = new PreviewTranslator({
      sessionId: 's1',
      document: { kind: 'pdf', pdf: fakePdf(page => [item(`Heading of page ${page}`, 60, 60)]) },
      translate,
    })
    instance.configure({ source: 'auto', target: 'en' })
    await instance.check()
    instance.setEnabled(true)
    instance.request([1])
    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(1))
    instance.setFormulaFilter(true)
    expect(instance.getSnapshot().pages.size).toBe(0)
    gates.splice(0).forEach(open => open())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(instance.getSnapshot().pages.size).toBe(0)
  })
})
