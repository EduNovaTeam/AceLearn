import { describe, expect, it } from 'vitest'
import {
  coursewarePalette, filterValues, imageQuads, mapCssColors, mapRgb, medianLightness, themeMatrix,
} from '@/lib/documents/theme-colors.js'
import { getTheme } from '@/theme/ThemeRegistry.js'

const WHITE = { r: 255, g: 255, b: 255 }
const BLACK = { r: 0, g: 0, b: 0 }
const paper = { r: 42, g: 39, b: 63 }
const ink = { r: 224, g: 222, b: 244 }

function theme(key) {
  const { meta, tokens } = getTheme(key)
  return { key: meta.key, scheme: meta.scheme, tokens }
}

describe('themeMatrix / mapRgb', () => {
  it('maps white to the page colour and black to the text colour in light and dark themes', () => {
    for (const dark of [false, true]) {
      const matrix = themeMatrix(paper, ink, dark)
      expect(mapRgb(matrix, WHITE)).toEqual(paper)
      expect(mapRgb(matrix, BLACK)).toEqual(ink)
    }
  })

  it('keeps hues in dark themes: lightness flips, red stays red and blue stays blue', () => {
    const matrix = themeMatrix(paper, ink, true)
    const red = mapRgb(matrix, { r: 204, g: 26, b: 26 })
    expect(red.r).toBeGreaterThan(red.g + 40)
    expect(red.r).toBeGreaterThan(red.b + 40)
    const blue = mapRgb(matrix, { r: 38, g: 89, b: 217 })
    expect(blue.b).toBeGreaterThan(blue.r + 40)
    // A dark blue comes out light, a light grey comes out dark.
    expect(blue.r + blue.g + blue.b).toBeGreaterThan(38 + 89 + 217)
    const grey = mapRgb(matrix, { r: 220, g: 220, b: 220 })
    expect(grey.r + grey.g + grey.b).toBeLessThan(300)
  })

  it('light themes map each channel linearly between the text and page colours', () => {
    const light = themeMatrix({ r: 255, g: 250, b: 243 }, { r: 87, g: 82, b: 121 }, false)
    expect(mapRgb(light, { r: 255, g: 0, b: 0 })).toEqual({ r: 255, g: 82, b: 121 })
  })
})

describe('coursewarePalette', () => {
  it('takes the page colour from the surface and the ink from the text of the theme', () => {
    const palette = coursewarePalette(theme('rose-pine-moon'))
    expect(palette).toMatchObject({ key: 'rose-pine-moon:dark', dark: true, paper: { r: 42, g: 39, b: 63 }, ink: { r: 224, g: 222, b: 244 } })
    expect(coursewarePalette(theme('rose-pine-dawn'))).toMatchObject({ dark: false, key: 'rose-pine-dawn:light' })
    expect(coursewarePalette({ key: 'x', scheme: 'dark', tokens: null })).toBeNull()
  })
})

describe('mapCssColors', () => {
  it('maps every colour of a computed value, keeps alpha and leaves transparent and url() parts alone', () => {
    const matrix = themeMatrix(paper, ink, true)
    expect(mapCssColors(matrix, 'linear-gradient(90deg, rgb(255, 255, 255) 0%, rgba(0, 0, 0, 0.5) 100%)'))
      .toBe('linear-gradient(90deg, rgb(42, 39, 63) 0%, rgba(224, 222, 244, 0.5) 100%)')
    expect(mapCssColors(matrix, 'rgba(0, 0, 0, 0)')).toBe('rgba(0, 0, 0, 0)')
    expect(mapCssColors(matrix, 'url("#grad") rgb(0, 0, 0)')).toBe('url("#grad") rgb(224, 222, 244)')
  })

  it('agrees with the SVG filter matrix row by row', () => {
    const values = filterValues(themeMatrix(paper, ink, true)).split(' ').map(Number)
    expect(values).toHaveLength(20)
    expect(values.slice(15)).toEqual([0, 0, 0, 1, 0])
    // White through the filter rows gives the page colour, like mapRgb.
    const row = index => values.slice(index * 5, index * 5 + 3).reduce((sum, value) => sum + value, 0) + values[index * 5 + 4]
    expect([0, 1, 2].map(index => Math.round(row(index) * 255))).toEqual([42, 39, 63])
  })
})

describe('imageQuads / medianLightness', () => {
  it('turns pdf.js image coordinates into corners and the share of the page they cover', () => {
    const [quad] = imageQuads(new Float32Array([0.1, 0.2, 0.1, 0.6, 0.6, 0.2]))
    expect(quad.points).toEqual([[0.1, 0.2], [0.1, 0.6], [0.6, 0.6], [0.6, 0.2]].map(point => point.map(Math.fround)))
    expect(quad.share).toBeCloseTo(0.2)
    expect(imageQuads(null)).toEqual([])
  })

  it('takes the dominant lightness of a page: a little dark text does not make it dark', () => {
    const pixels = (count, value) => Array.from({ length: count }, () => [value, value, value, 255]).flat()
    expect(medianLightness(new Uint8ClampedArray([...pixels(70, 255), ...pixels(30, 0)]))).toBeCloseTo(1)
    expect(medianLightness(new Uint8ClampedArray([...pixels(70, 20), ...pixels(30, 255)]))).toBeLessThan(0.1)
  })
})
