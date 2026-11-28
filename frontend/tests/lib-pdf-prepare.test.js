import { expect, it, vi } from 'vitest'
import { prepareMaterials } from '@/lib/pdf/prepare.js'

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

it('adds screenshots only for textless nearby pages when explaining, at most three', async () => {
  const text = vi.fn(async (pageNumber) => (pageNumber === 7 || pageNumber === 10 ? '' : `第 ${pageNumber} 页文字`))
  const material = vi.fn(async (pageNumber) => ({
    pageNumber, text: '', image: `data:image/jpeg;base64,page-${pageNumber}`,
  }))
  const result = await prepareMaterials(
    { text, material },
    { pageNumber: 9, totalPages: 12, kind: 'explain' },
    new AbortController().signal,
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
  )
  const clipped = result.nearbyPages.find(page => page.pageNumber === 8)
  expect(clipped.text.length).toBeLessThanOrEqual(8000)
  expect(clipped.text).toContain('【页文字节选】')
})
