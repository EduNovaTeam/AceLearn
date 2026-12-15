import { afterEach, describe, expect, it } from 'vitest'
import { MarkdownDocument, parseMarkdown, prepareMarkdown } from '@/lib/documents/markdown.js'
import { t } from '@/i18n/Index.js'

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
    expect(explain).not.toHaveProperty('getPageImage')
    // Neighbouring units at depth 2, never the unit's own subsections.
    expect(explain.nearbyPages.map(page => page.pageNumber)).toEqual([1, 2, 7])
    expect(explain.nearbyPages[1].text).toBe('# Chapter\nChapter text.')

    const question = await prepareMarkdown(doc, { pageNumber: 3, kind: 'question' }, signal, { before: 0, after: 1 }, 2)
    expect(question.currentPage.text).toBe(
      '## Part A\nA text with $x^2$.\n\n【下层标题（不含内容）】\n### Detail A1\n  #### Deep A1a\n### Detail A2',
    )
    expect(question.nearbyPages.map(page => page.pageNumber)).toEqual([7])
    expect(question).not.toHaveProperty('getPageImage')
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

  it('renders the note-app syntax: front matter, callouts, containers, math delimiters, anchors and a table of contents', async () => {
    const doc = await render([
      '---', 'title: 笔记', 'tags: [a, b]', '---', '', '[TOC]', '',
      '# 第一章 {#intro}', '',
      '> [!NOTE]', '> GitHub 提示。', '',
      '> [!tip]- 折叠的提示', '> 折叠内容。', '',
      '::: details 展开看看', '细节。', ':::', '',
      '::: warning 小心', '警告。', ':::', '',
      '## 公式', '', '行内 \\(a^2+b^2=c^2\\)，化学 $\\ce{H2O}$。', '', '\\[', '\\int_0^1 x\\,dx', '\\]', '',
      '**注意：**这里是粗体。[回到开头](#intro)、[到公式](#公式)、[另一篇](other.md)、[网页](https://example.com)',
    ].join('\n'))
    const root = doc.container
    // Front matter stays a properties block in the opening section: no extra heading section.
    expect(doc.units.map(unit => unit.title)).toEqual(['', '第一章', '公式'])
    expect(root.querySelector('.md-front-matter code.language-yaml')?.textContent).toContain('title: 笔记')
    expect(root.querySelector('hr')).toBeNull()
    // Headings carry ids (custom or GitHub style), and [TOC] lists them.
    expect(root.querySelector('h1').id).toBe('md-intro')
    expect(root.querySelector('h1').textContent).toBe('第一章')
    expect(root.querySelector('h2').id).toBe('md-公式')
    expect([...root.querySelectorAll('.md-toc a')].map(link => [link.getAttribute('href'), link.textContent])).toEqual([['#intro', '第一章'], ['#公式', '公式']])
    // GitHub alerts, Obsidian foldable callouts and titled containers.
    const note = root.querySelector('div.md-callout[data-callout="note"]')
    expect(note.querySelector('.md-callout-title').textContent).toBe('Note')
    expect(note.textContent).toContain('GitHub 提示。')
    expect(note.textContent).not.toContain('[!NOTE]')
    const folded = root.querySelector('details.md-callout-tip')
    expect(folded.hasAttribute('open')).toBe(false)
    expect(folded.querySelector('summary').textContent).toBe('折叠的提示')
    expect([...root.querySelectorAll('details.md-callout > summary')].map(node => node.textContent)).toEqual(['折叠的提示', '展开看看'])
    expect(root.querySelector('.md-callout-warning .md-callout-title').textContent).toBe('小心')
    // \( \), \[ \] and mhchem become formulas; bold next to Chinese punctuation works.
    expect(root.querySelectorAll('section.md-unit')[2].querySelectorAll('.katex')).toHaveLength(3)
    expect(root.querySelector('.katex-display')).toBeTruthy()
    expect(root.querySelector('.katex-error')).toBeNull()
    expect(root.querySelector('strong').textContent).toBe('注意：')

    // #anchors ask the preview to scroll to the target; local files are inert; web links open outside.
    const targets = []
    root.addEventListener('deckrush-anchor', event => targets.push(event.detail.target))
    const click = (link) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true })
      link.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(click(root.querySelector('a[href="#intro"]:not(.md-toc a)'))).toBe(true)
    expect(click(root.querySelector('.md-toc a[href="#公式"]'))).toBe(true)
    expect(targets).toEqual([root.querySelector('h1'), root.querySelector('h2')])
    const local = root.querySelector('a[href="other.md"]')
    expect(click(local)).toBe(true)
    expect(local.dataset.tooltip).toContain('other.md')
    const web = root.querySelector('a[href="https://example.com"]')
    expect(web.getAttribute('target')).toBe('_blank')
  })

  it('renders Obsidian links and embeds, image sizes, local audio / video, every highlight.js language and mermaid placeholders', async () => {
    const doc = await render([
      '# 附件', '',
      '[[其它笔记|别名]] [[其它笔记#小节]] [[#附件]]', '',
      '![[images/图 1.png|120]] ![[chart.png]] ![[讲解.mp4]] ![[录音.m4a]] ![[另一篇]]', '',
      '![示意图|80x40](images/b.png)', '',
      '<video src="clips/a.webm" poster="clips/a.jpg" controls></video>', '',
      '```matlab', 'x = linspace(0, 1, 10);', '```',
    ].join('\n'))
    const root = doc.container
    const links = [...root.querySelectorAll('.md-wikilink')]
    expect(links.map(link => link.textContent)).toEqual(['别名', '其它笔记 › 小节', '附件', '另一篇'])
    expect(root.querySelector('a.md-wikilink').getAttribute('href')).toBe('#附件')
    const [embedded, bare, sized] = root.querySelectorAll('img')
    expect(embedded.dataset.mdSrc).toBe('images/图 1.png')
    expect(embedded.getAttribute('width')).toBe('120')
    expect(bare.dataset.mdSrc).toBe('chart.png')
    expect(sized.getAttribute('alt')).toBe('示意图')
    expect([sized.getAttribute('width'), sized.getAttribute('height')]).toEqual(['80', '40'])
    doc.attach('s-1')
    expect(root.querySelector('video[controls]').getAttribute('src')).toBe('/api/learning/sessions/s-1/asset?src=%E8%AE%B2%E8%A7%A3.mp4')
    expect(root.querySelector('audio').getAttribute('src')).toBe('/api/learning/sessions/s-1/asset?src=%E5%BD%95%E9%9F%B3.m4a')
    const raw = root.querySelectorAll('video')[1]
    expect(raw.getAttribute('src')).toBe('/api/learning/sessions/s-1/asset?src=clips%2Fa.webm')
    expect(raw.getAttribute('poster')).toBe('/api/learning/sessions/s-1/asset?src=clips%2Fa.jpg')
    // MATLAB is outside highlight.js's common set; courseware colours it.
    expect(root.querySelector('code.language-matlab .hljs-built_in, code.language-matlab .hljs-number')).toBeTruthy()
    const parsed = parseMarkdown('```mermaid\nflowchart LR\n  A --> B\n```').html
    expect(parsed).toContain('class="md-diagram" data-diagram="mermaid"')
    expect(parsed).toContain('A --&gt; B')
  })

  it('shows why a diagram cannot be drawn, keeps its source and still opens the document', async () => {
    const doc = await render('# 图\n\n```mermaid\nflowchart LR\n  A -->\n```\n\n后文。')
    const block = doc.container.querySelector('.md-diagram')
    expect(block.dataset.state).toBe('error')
    expect(block.querySelector('.md-diagram-error').textContent.startsWith(t('markdown.diagramFailed', { reason: '' }))).toBe(true)
    expect(block.querySelector('.md-diagram-source').textContent).toContain('A -->')
    expect(doc.container.textContent).toContain('后文。')
  })

  it('refuses a file that is not UTF-8 text', async () => {
    await expect(MarkdownDocument.render({ arrayBuffer: async () => new Uint8Array([0xff, 0xfe, 0x00]).buffer }))
      .rejects.toThrow('无法打开 Markdown：文件不是 UTF-8 文本。')
  })
})
