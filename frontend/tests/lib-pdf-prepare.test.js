import { expect, it, vi } from 'vitest'
import { prepareMaterials } from '@/lib/pdf/prepare.js'

const FIVE = { before: 5, after: 5 }

function counters() {
  let active = 0, maximum = 0
  return {
    enter() { active += 1; maximum = Math.max(maximum, active) },
    leave() { active -= 1 },
    get maximum() { return maximum },
  }
}

it('prepares the current image and bounded nearby-page text for both kinds', async () => {
  const gate = counters()
  const text = vi.fn(async (pageNumber) => {
    gate.enter()
    await new Promise(resolve => setTimeout(resolve, 2))
    gate.leave()
    return `第 ${pageNumber} 页`
  })
  const material = vi.fn(async (pageNumber) => ({
    pageNumber, text: `第 ${pageNumber} 页`, image: `data:image/jpeg;base64,page-${pageNumber}`,
  }))
  for (const kind of ['explain', 'question']) {
    text.mockClear()
    material.mockClear()
    const result = await prepareMaterials(
      { text, material },
      { pageNumber: 9, totalPages: 12, kind },
      new AbortController().signal,
      FIVE,
    )
    expect(material).toHaveBeenCalledTimes(1)
    expect(material).toHaveBeenCalledWith(9, expect.any(AbortSignal))
    expect(result.currentPage).toEqual({ pageNumber: 9, text: '第 9 页', image: 'data:image/jpeg;base64,page-9' })
    expect(result.nearbyPages.map(page => page.pageNumber)).toEqual([4, 5, 6, 7, 8, 10, 11, 12])
    expect(result.nearbyPages.every(page => page.image === undefined)).toBe(true)
    expect(gate.maximum).toBeGreaterThan(1)
    expect(gate.maximum).toBeLessThanOrEqual(4)
  }
})

it('takes the requested number of pages before and after, clipped to the document', async () => {
  const text = vi.fn(async pageNumber => `第 ${pageNumber} 页`)
  const material = vi.fn(async pageNumber => ({ pageNumber, text: '', image: 'data:image/jpeg;base64,/9j/' }))
  const prepare = range => prepareMaterials({ text, material }, { pageNumber: 9, totalPages: 30, kind: 'question' }, new AbortController().signal, range)
  expect((await prepare({ before: 2, after: 0 })).nearbyPages.map(page => page.pageNumber)).toEqual([7, 8])
  expect((await prepare({ before: 0, after: 0 })).nearbyPages).toEqual([])
  const wide = (await prepare({ before: 20, after: 20 })).nearbyPages.map(page => page.pageNumber)
  expect(wide).toEqual([...Array.from({ length: 8 }, (_, index) => index + 1), ...Array.from({ length: 20 }, (_, index) => index + 10)])
})

it('adds screenshots only for textless nearby pages when explaining, at most three', async () => {
  const text = vi.fn(async (pageNumber) => (pageNumber === 7 || pageNumber === 10 ? '' : `第 ${pageNumber} 页文字`))
  const material = vi.fn(async (pageNumber) => ({
    pageNumber, text: '', image: `data:image/jpeg;base64,page-${pageNumber}`,
  }))
  const result = await prepareMaterials(
    { text, material },
    { pageNumber: 9, totalPages: 12, kind: 'explain' },
    new AbortController().signal,
    FIVE,
  )
  const withImage = result.nearbyPages.filter(page => page.image)
  expect(withImage.map(page => page.pageNumber)).toEqual([7, 10])
  expect(material.mock.calls.map(call => call[0])).toEqual([9, 7, 10])
})

it('clips oversized nearby-page text to the request limit', async () => {
  const text = vi.fn(async (pageNumber) => (pageNumber === 8 ? 'x'.repeat(9000) : `第 ${pageNumber} 页`))
  const material = vi.fn(async (pageNumber) => ({ pageNumber, text: '', image: 'data:image/jpeg;base64,/9j/' }))
  const result = await prepareMaterials(
    { text, material },
    { pageNumber: 9, totalPages: 12, kind: 'question' },
    new AbortController().signal,
    FIVE,
  )
  const clipped = result.nearbyPages.find(page => page.pageNumber === 8)
  expect(clipped.text.length).toBeLessThanOrEqual(8000)
  expect(clipped.text).toContain('【页文字节选】')
})
