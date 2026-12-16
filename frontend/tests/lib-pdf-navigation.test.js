import { describe, expect, it } from 'vitest'
import { destinationScroll, destinationView, pageFromInput, resolveDestination, webLink } from '@/lib/pdf/navigation.js'

const size = { width: 648, height: 920 }
const view = { size, base: 600, zoom: 1.25, paired: false }
// A 300×600 user-space CropBox beginning at (10, 30), displayed at UserUnit=2.
const viewport = {
  width: 600, height: 1200, viewBox: [10, 30, 310, 630],
  convertToViewportPoint: (x, y) => [2 * (x - 10), 2 * (630 - y)],
}
const destination = (name, ...args) => ({ number: 2, viewport, explicit: [1, { name }, ...args] })

describe('PDF destinations in the courseware column', () => {
  it('resolves indirect, named and zero-based targets without crossing document bounds', async () => {
    const pdf = {
      numPages: 3,
      getDestination: async name => name === 'sec' ? [{ num: 32, gen: 0 }, { name: 'Fit' }] : null,
      cachedPageNumber: () => null,
      getPageIndex: async ref => ref.num === 32 ? 1 : -1,
      getPage: async page => ({ getViewport: () => ({ page }) }),
    }
    expect((await resolveDestination(pdf, 'sec')).viewport.page).toBe(2)
    expect((await resolveDestination(pdf, [0, { name: 'FitB' }])).number).toBe(1)
    for (const invalid of ['missing', null, [3, { name: 'Fit' }], [-1, { name: 'Fit' }], [{ num: 1, gen: 0 }, { name: 'Fit' }]]) {
      expect(await resolveDestination(pdf, invalid)).toBeNull()
    }
  })

  it('maps points and rectangles through the crop box and honors native zoom or fit instructions', () => {
    const point = destinationView(destination('XYZ', 85, 480, 0), view)
    expect(point).toMatchObject({ page: 2, zoom: 1.25, x: 0.25, y: 0.25 })
    expect(destinationScroll(point, { left: 24, top: 1000, width: 800, height: 1600 }, size, 0))
      .toEqual({ left: 200, top: 1340 })
    expect(destinationView(destination('XYZ', null, null, 1.5), view).zoom).toBe(2)
    for (const name of ['Fit', 'FitB', 'FitV', 'FitBV']) {
      expect(destinationView(destination(name, 10), view).zoom).toBeCloseTo(2 / 3)
    }
    for (const name of ['FitH', 'FitBH']) {
      expect(destinationView(destination(name, 330), view)).toMatchObject({ zoom: 1, y: 0.5 })
    }
    expect(destinationView(destination('FitR', 160, 480, 10, 180), view)).toMatchObject({ x: 0, y: 0.25, zoom: 4 / 3 })
    expect(destinationView(destination('FitR', 0, 20, 0, 50), view)).toBeNull()
    expect(destinationView(destination('FitH', 330), { ...view, paired: true }).zoom).toBe(1)
  })

  it('does not confuse physical page numbers with printed labels or run local application URLs', () => {
    const labels = ['i', 'ii', '1', 'Appendix A']
    expect(pageFromInput('1', labels, 4)).toBe(1)
    expect(pageFromInput('ii', labels, 4)).toBe(2)
    expect(pageFromInput(' Appendix A ', labels, 4)).toBe(4)
    for (const text of ['', '1.5', '5', '1e0']) expect(pageFromInput(text, labels, 4)).toBe(0)
    expect(webLink('https://example.org/lesson')).toBe('https://example.org/lesson')
    for (const url of ['file:///other.pdf', 'relative.pdf', `${location.origin}/read/other`, 'data:text/plain,hello']) {
      expect(webLink(url)).toBeNull()
    }
  })
})
