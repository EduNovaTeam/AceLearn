import { describe, expect, it } from 'vitest'
import { createPdfSearch, pdfMatchRanges } from '@/lib/pdf/find.js'

function documentSearch(pages) {
  return createPdfSearch({
    numPages: pages.length,
    getPage: page => ({ getTextContent: async () => ({ items: await pages[page - 1]() }) }),
  })
}
async function collect(results) {
  const pages = []
  for await (const result of results) pages.push(result)
  return pages
}

describe('PDF text search', () => {
  it('resolves literal phrases across PDF runs, English line breaks, and nested spans without shifting later hits', async () => {
    const search = documentSearch([() => [
      { str: 'Intro', hasEOL: true }, { str: 'x^' }, { str: '2' }, { str: '', hasEOL: true },
      { str: '+ y' }, { str: '   X^2 + Y' },
    ]])
    const [{ hits }] = await collect(search(' x^2  + y ', 1, new AbortController().signal))
    const layer = document.createElement('div')
    layer.innerHTML = '<span>Intro</span><br><span>x^</span><span>2</span><br><span><span>+ y</span></span><span>   X^2 + Y</span>'
    const ranges = pdfMatchRanges(layer, hits)
    expect(ranges.map(range => range.toString())).toEqual(['x^2+ y', 'X^2 + Y'])
    expect(ranges[0].startContainer).toBe(layer.children[2].firstChild)
    expect(ranges[0].startOffset).toBe(0)
    layer.lastChild.remove()
    expect(pdfMatchRanges(layer, hits).map(range => range.toString())).toEqual(['x^2+ y'])
  })

  it('finds Chinese split across lines, wraps from the focused page and never matches across pages', async () => {
    const search = documentSearch([
      () => [{ str: '示例' }],
      () => [{ str: '课' }, { str: '件', hasEOL: true }, { str: '示例' }],
      () => [{ str: '课件' }],
    ])
    const pages = await collect(search('课件示例', 2, new AbortController().signal))
    expect(pages.map(({ page, hits }) => [page, hits])).toEqual([[2, [0, 4]], [3, []], [1, []]])
  })

  it('retires stale results and reuses the one in-flight page when the search changes', async () => {
    const first = Promise.withResolvers(), started = Promise.withResolvers()
    const reads = []
    const search = documentSearch([
      () => { reads.push(1); started.resolve(); return first.promise },
      () => { reads.push(2); return [{ str: 'new' }] },
    ])
    const old = new AbortController()
    const stale = collect(search('old', 1, old.signal))
    await started.promise
    old.abort()
    const live = new AbortController()
    const updated = collect(search('new', 2, live.signal))
    await Promise.resolve()
    expect(reads).toEqual([1])
    first.resolve([{ str: 'old and new' }])
    expect(await stale).toEqual([])
    expect((await updated).map(page => page.hits)).toEqual([[0, 3], [8, 11]])
    expect((await collect(search('old', 1, live.signal))).map(page => page.hits)).toEqual([[0, 3], []])
    expect(reads).toEqual([1, 2])
  })

  it('distinguishes a scan from an extraction error and keeps searching subsequent pages', async () => {
    const search = documentSearch([() => [], () => { throw new Error('unreadable') }, () => [{ str: 'text' }]])
    expect(await collect(search('text', 1, new AbortController().signal))).toEqual([
      { page: 1, hasText: false, failed: false, hits: [] },
      { page: 2, hasText: false, failed: true, hits: [] },
      { page: 3, hasText: true, failed: false, hits: [0, 4] },
    ])
  })
})
