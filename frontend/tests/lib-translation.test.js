import { describe, expect, it, vi } from 'vitest'
import {
  browserLanguage, enoughText, matchLanguage, needsTranslation, targetLanguage, translationSettings,
} from '@/lib/translation/languages.js'
import { pdfBlocks } from '@/lib/translation/pdf-blocks.js'
import { blockPaint } from '@/lib/translation/paint.js'
import { shrinkToFit } from '@/lib/translation/fit.js'
import { OfficeTranslation, paragraphText } from '@/lib/translation/office.js'
import { PreviewTranslator } from '@/lib/translation/translator.js'
import { COLUMN_GAP, pageRows, pairColumn, pairedBase, placeColumn, stackPages } from '@/lib/layout/preview.js'

describe('translation languages', () => {
  it('maps browser language tags to the offered languages, Traditional Chinese by region or script', () => {
    expect(matchLanguage('zh-CN')).toBe('zh-Hans')
    expect(matchLanguage('zh')).toBe('zh-Hans')
    expect(matchLanguage('zh-TW')).toBe('zh-Hant')
    expect(matchLanguage('zh-Hant-HK')).toBe('zh-Hant')
    expect(matchLanguage('en-GB')).toBe('en')
    expect(matchLanguage('tlh')).toBeNull()
    expect(browserLanguage(['tlh', 'fr-CA', 'en'])).toBe('fr')
    expect(browserLanguage([])).toBe('en')
    expect(targetLanguage({ targetLanguage: 'browser' }, ['ja-JP'])).toBe('ja')
    expect(targetLanguage({ targetLanguage: 'de' }, ['ja-JP'])).toBe('de')
  })

  it('defaults missing or unknown settings', () => {
    expect(translationSettings(null)).toEqual({ showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'browser' })
    expect(translationSettings({ showOriginal: false, sourceLanguage: 'xx', targetLanguage: 'ko' }))
      .toEqual({ showOriginal: false, sourceLanguage: 'auto', targetLanguage: 'ko' })
  })

  it('skips blocks without letters and blocks already written in the target script', () => {
    expect(needsTranslation('x^2 + y^2 = 1', 'en')).toBe(true)
    expect(needsTranslation('12.5 %  →  3', 'en')).toBe(false)
    expect(needsTranslation('信号与系统', 'zh-Hans')).toBe(false)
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

function translator(options = {}) {
  const translate = options.translate ?? vi.fn(async (_session, body) => body.blocks.map(text => `译:${text}`))
  const fallback = options.fallback ?? vi.fn(async () => { throw new Error('unavailable') })
  const instance = new PreviewTranslator({ sessionId: 's1', document: { kind: 'pdf', pdf: fakePdf(options.items ?? englishPage) }, translate, fallback })
  instance.configure({ source: 'auto', target: 'zh-Hans' })
  return { instance, translate, fallback }
}

describe('PreviewTranslator', () => {
  it('only offers translation for a courseware with enough text', async () => {
    const scanned = translator({ items: () => [] }).instance
    await scanned.check()
    expect(scanned.getSnapshot().available).toBe(false)
    scanned.setEnabled(true)
    expect(scanned.getSnapshot().enabled).toBe(false)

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
    expect(translate).toHaveBeenCalledWith('s1', { page: 2, source: 'auto', target: 'zh-Hans', blocks: ['Page 2 title'] }, expect.any(AbortSignal))
    expect(instance.getSnapshot().pages.get(2)).toMatchObject({ engine: 'gateway', texts: ['译:Page 2 title', null] })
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

  it('drops queued pages the view has moved away from and never writes back results of old settings', async () => {
    const gates = []
    const translate = vi.fn((_session, body) => new Promise((resolve) => { gates.push(() => resolve(body.blocks.map(text => `译:${text}`))) }))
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
})
