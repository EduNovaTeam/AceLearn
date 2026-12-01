import { afterEach, describe, expect, it } from 'vitest'
import { MarkdownDocument, parseMarkdown, prepareMarkdown } from '@/lib/documents/markdown.js'

const SOURCE = [
  'Intro line before any heading.', //            1: preamble
  '',
  '# Chapter', //                                 2
  'Chapter text.',
  '## Part A', //                                 3
  'A text with $x^2$.',
  '### Detail A1', //                             4
  'A1 text.',
  '#### Deep A1a', //                             5
  'A1a text.',
  '### Detail A2', //                             6
  'A2 text.',
  '## Part B', //                                 7
  'B text.',
  '```md',
  '# not a heading inside code',
  '```',
  '> ## not top level (quoted)',
].join('\n')

const blob = text => ({ arrayBuffer: async () => new TextEncoder().encode(text).buffer })
const opened = []
async function render(text = SOURCE) {
  const doc = await MarkdownDocument.render(blob(text))
  opened.push(doc)
  return doc
}
afterEach(() => { for (const doc of opened.splice(0)) doc.destroy() })

describe('Markdown courseware', () => {
  it('splits at top-level headings only, with the text before the first heading as its own section', async () => {
    const { units } = parseMarkdown(SOURCE)
    expect(units.map(unit => [unit.level, unit.title])).toEqual([
      [0, ''], [1, 'Chapter'], [2, 'Part A'], [3, 'Detail A1'], [4, 'Deep A1a'], [3, 'Detail A2'], [2, 'Part B'],
    ])
    const doc = await render()
    expect(doc.pageCount).toBe(7)
    expect(doc.pages).toHaveLength(7)
    expect(doc.pages[0].textContent).toContain('Intro line')
    expect(doc.pages[6].textContent).toContain('not a heading inside code')
    // Without text before the first heading there is no opening section; without headings the file is one section.
    expect((await render('# Only\ntext')).pageCount).toBe(1)
    expect((await render('[ref]: https://example.com\n# Title\nbody')).pageCount).toBe(1)
    expect((await render('just text\n\nmore')).pageCount).toBe(1)
    await expect(render('   \n')).rejects.toThrow('Markdown 文件是空的。')
  })

  it('maps a position to its heading at the configured depth and spans that heading up to the next one at that depth', async () => {
    const doc = await render()
    // depth 2: Detail A1, Deep A1a and Detail A2 all belong to Part A.
    expect([4, 5, 6].map(page => doc.focusUnit(page, 2))).toEqual([3, 3, 3])
    expect(doc.unitEnd(3, 2)).toBe(6)
    // depth 3: Detail A1 is its own unit (with Deep A1a); Part A alone covers only its own text.
    expect(doc.focusUnit(5, 3)).toBe(4)
    expect(doc.unitEnd(3, 3)).toBe(3)
    expect(doc.unitEnd(4, 3)).toBe(5)
    // depth 1: everything under Chapter; the opening text stays on its own.
    expect([3, 4, 7].map(page => doc.focusUnit(page, 1))).toEqual([2, 2, 2])
    expect(doc.unitEnd(2, 1)).toBe(7)
    expect(doc.focusUnit(1, 1)).toBe(1)
    expect(doc.chain(5)).toEqual([5, 4, 3, 2])
  })

  it('explains a unit from its Markdown source and asks with the heading, its own text and the headings below', async () => {
    const doc = await render()
    const signal = new AbortController().signal
    const explain = await prepareMarkdown(doc, { pageNumber: 3, kind: 'explain' }, signal, { before: 5, after: 5 }, 2)
    expect(explain.currentPage).toEqual({
      pageNumber: 3,
      text: '## Part A\nA text with $x^2$.\n### Detail A1\nA1 text.\n#### Deep A1a\nA1a text.\n### Detail A2\nA2 text.',
    })
    expect(explain.currentPage).not.toHaveProperty('image')
    // Neighbouring units at depth 2, never the unit's own subsections.
    expect(explain.nearbyPages.map(page => page.pageNumber)).toEqual([1, 2, 7])
    expect(explain.nearbyPages[1].text).toBe('# Chapter\nChapter text.')

    const question = await prepareMarkdown(doc, { pageNumber: 3, kind: 'question' }, signal, { before: 0, after: 1 }, 2)
    expect(question.currentPage.text).toBe(
      '## Part A\nA text with $x^2$.\n\n【下层标题（不含内容）】\n### Detail A1\n  #### Deep A1a\n### Detail A2',
    )
    expect(question.nearbyPages.map(page => page.pageNumber)).toEqual([7])
  })

  it('loads relative images from the session only once it is known; remote and data images load as written', async () => {
    const doc = await render('# Pictures\n![local](images/a%20b.png)\n![web](https://example.com/x.png)\n<img src="../up.svg">')
    const [local, web, raw] = doc.container.querySelectorAll('img')
    expect(local.getAttribute('src')).toBeNull()
    expect(raw.getAttribute('src')).toBeNull()
    expect(web.getAttribute('src')).toBe('https://example.com/x.png')
    doc.attach('s-1')
    expect(local.getAttribute('src')).toBe('/api/learning/sessions/s-1/asset?src=images%2Fa%2520b.png')
    expect(raw.getAttribute('src')).toBe('/api/learning/sessions/s-1/asset?src=..%2Fup.svg')
  })

  it('refuses a file that is not UTF-8 text', async () => {
    await expect(MarkdownDocument.render({ arrayBuffer: async () => new Uint8Array([0xff, 0xfe, 0x00]).buffer }))
      .rejects.toThrow('无法打开 Markdown：文件不是 UTF-8 文本。')
  })
})
