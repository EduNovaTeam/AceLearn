// PPT / Word 页面的「课件使用主题配色」：逐个元素把计算后的颜色换成主题配色（lib/documents/theme-colors.js），
// 写成 !important 的内联样式。面积不到半页的图片不动；占半页以上的图片与背景图、以及 PPT 的图表画布套主题滤镜；
// 深色主题下本来就是深色的页不变。
// 每个改过的元素在 data-courseware-original 里记下改动前的内联值与计算值：关掉、换主题时按它还原，
// 给模型截图时（modern-screenshot 的 onCloneEachNode）按它把副本换回原色。原件与译文副本（cloneNode）都适用。
import { parseColor } from '@/theme/ColorUtils.js'
import {
  coursewareFilter, DARK_PAGE_LIGHTNESS, LARGE_IMAGE_SHARE, lightness, mapCssColors, medianLightness,
} from './theme-colors.js'

/** 页面上：'themed' 已换色，'original' 深色页保持原样。 */
export const PAGE_STATE = 'data-courseware-theme'
/** 改过的元素上：[属性, 原内联值, 原内联优先级, 原计算值] 的 JSON 列表。 */
const ORIGINAL = 'data-courseware-original'
const BORDER_SIDES = ['top', 'right', 'bottom', 'left']
const SAMPLE_SIZE = 24
/** 每处理几页让出一次主线程，大课件换色时界面不卡住。 */
const PAGES_PER_SLICE = 4

const visible = color => Boolean(color) && !/^rgba\([^)]*,\s*0\)$/.test(color)
const hasColor = value => value.includes('rgb')
const drawn = (style, width) => style !== 'none' && style !== 'hidden' && parseFloat(width) > 0

/** 计算后 background-image 里的第一个 url(...) 地址（图片可能是很长的 data: URL，不用正则）。 */
function backgroundUrl(value) {
  const start = value.indexOf('url(')
  if (start < 0) return ''
  const quote = value[start + 4]
  if (quote === '"' || quote === '\'') return value.slice(start + 5, value.indexOf(quote, start + 5))
  return value.slice(start + 4, value.indexOf(')', start + 4))
}

/**
 * 一个元素要改的样式：[属性, 新值, 原计算值]。
 * @param {{ filter: string, matrix: number[][], pageArea: number }} context 主题滤镜、颜色矩阵与页面面积
 */
function plan(element, style, { filter: themeFilter, matrix, pageArea }) {
  const tag = element.localName
  const filter = () => [['filter', themeFilter, style.filter]]
  const share = () => {
    const { width, height } = element.getBoundingClientRect()
    return pageArea > 0 ? (width * height) / pageArea : 0
  }
  // 图表画布随主题；图片与背景图按面积：大的随主题，小的保持原样（它们自身的颜色也不动）。
  if (tag === 'canvas') return filter()
  const picture = tag === 'img' || tag === 'image' || tag === 'video'
    || (!element.firstElementChild && backgroundUrl(style.backgroundImage) !== '')
  if (picture) return share() >= LARGE_IMAGE_SHARE ? filter() : []

  const changes = []
  const add = (property, value) => changes.push([property, value])
  if (visible(style.color)) add('color', style.color)
  if (visible(style.backgroundColor)) add('background-color', style.backgroundColor)
  if (style.backgroundImage.includes('gradient')) add('background-image', style.backgroundImage)
  for (const side of BORDER_SIDES) {
    if (drawn(style.getPropertyValue(`border-${side}-style`), style.getPropertyValue(`border-${side}-width`))) {
      add(`border-${side}-color`, style.getPropertyValue(`border-${side}-color`))
    }
  }
  if (drawn(style.outlineStyle, style.outlineWidth)) add('outline-color', style.outlineColor)
  if (style.textDecorationLine !== 'none') add('text-decoration-color', style.textDecorationColor)
  if (style.boxShadow !== 'none') add('box-shadow', style.boxShadow)
  if (style.textShadow !== 'none') add('text-shadow', style.textShadow)
  const textFill = style.getPropertyValue('-webkit-text-fill-color')
  if (textFill && textFill !== style.color) add('-webkit-text-fill-color', textFill)
  if (element instanceof SVGElement) {
    if (hasColor(style.fill)) add('fill', style.fill)
    if (hasColor(style.stroke)) add('stroke', style.stroke)
    if (tag === 'stop') add('stop-color', style.stopColor)
  }
  return changes
    .filter(([, value]) => hasColor(value))
    .map(([property, value]) => [property, mapCssColors(matrix, value), value])
}

/** 关掉主题配色：按记录恢复一页（或它的副本）里改过的内联样式。 */
export function restoreOfficeTheme(page) {
  const changed = page.hasAttribute(ORIGINAL) ? [page, ...page.querySelectorAll(`[${ORIGINAL}]`)] : page.querySelectorAll(`[${ORIGINAL}]`)
  for (const element of changed) {
    for (const [property, value, priority] of JSON.parse(element.getAttribute(ORIGINAL))) {
      if (value) element.style.setProperty(property, value, priority)
      else element.style.removeProperty(property)
    }
    element.removeAttribute(ORIGINAL)
  }
  page.removeAttribute(PAGE_STATE)
}

/**
 * modern-screenshot 的 onCloneEachNode：截图副本里改过的元素换回原来的颜色（给模型的页面图片保持原样）。
 * 副本的 -webkit-text-fill-color 抄的是计算值（跟着换过的文字色），文字按它画：没有单独记录时随原文字色一起换回。
 */
export function originalColors(clone) {
  if (clone.nodeType !== 1 || !clone.hasAttribute(ORIGINAL)) return
  const changes = JSON.parse(clone.getAttribute(ORIGINAL))
  for (const [property, , , computed] of changes) clone.style.setProperty(property, computed)
  const color = changes.find(([property]) => property === 'color')
  if (color && !changes.some(([property]) => property === '-webkit-text-fill-color')) {
    clone.style.setProperty('-webkit-text-fill-color', color[3])
  }
}

const pictureLightness = new Map()

/** 图片的亮度中位数（同一张母版背景、同一张图只算一次）。 */
async function imageLightness(url) {
  const key = `${url.length}:${url.slice(0, 64)}:${url.slice(-64)}`
  if (pictureLightness.has(key)) return pictureLightness.get(key)
  let value = 1
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = SAMPLE_SIZE
    canvas.height = SAMPLE_SIZE
    const context = canvas.getContext('2d', { willReadFrequently: true })
    context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
    value = medianLightness(context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data)
  } catch {
    // 读不出的背景图按浅色处理（照常换色）。
  }
  pictureLightness.set(key, value)
  return value
}

/** 页面铺色的网格：每格取覆盖它中心、文档顺序最靠后（画在最上面）的填色。 */
const GRID_COLUMNS = 16
const GRID_ROWS = 9
const SHAPES = new Set(['rect', 'ellipse', 'circle', 'path', 'polygon'])

/** 一个元素铺出的颜色：亮度（0～1）、要解码再算的图片地址，或没有不透明的铺色时为 null。 */
function fillOf(element, style) {
  const tag = element.localName
  if (tag === 'img' || tag === 'image') {
    const url = tag === 'img' ? element.currentSrc || element.src : element.href?.baseVal
    return url ? { url } : null
  }
  if (element instanceof SVGElement) {
    if (!SHAPES.has(tag) || Number(style.fillOpacity) < 0.5) return null
    const color = parseColor(style.fill)
    return color && color.a >= 0.5 ? { value: lightness(color) } : null
  }
  const url = backgroundUrl(style.backgroundImage)
  if (url) return { url }
  if (style.backgroundImage.includes('gradient')) {
    const stops = [...style.backgroundImage.matchAll(/rgba?\([^)]*\)/g)].map(match => parseColor(match[0])).filter(Boolean)
    if (stops.length) return { value: stops.reduce((sum, color) => sum + lightness(color), 0) / stops.length }
  }
  const color = parseColor(style.backgroundColor)
  return color && color.a >= 0.5 ? { value: lightness(color) } : null
}

/**
 * 页面的主色调：把页面分成 16×9 格，每格取画在最上面的铺色（背景、色块、形状、图片），取各格的中位数。
 * 深色设计的幻灯片多半是深色色块或背景图铺满，不一定写在幻灯片背景上。
 * 位置在同一次同步遍历里量完（等待会让 Vue 刷新、页面挪位），之后才解码图片。
 */
async function pageLightness(page) {
  const box = page.getBoundingClientRect()
  if (!box.width || !box.height) return 1
  const fills = []
  for (const element of [page, ...page.querySelectorAll('*')]) {
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.5) continue
    const fill = fillOf(element, style)
    if (!fill) continue
    const rect = element.getBoundingClientRect()
    fills.push({
      ...fill,
      left: (rect.left - box.left) / box.width, right: (rect.right - box.left) / box.width,
      top: (rect.top - box.top) / box.height, bottom: (rect.bottom - box.top) / box.height,
    })
  }
  const cells = new Array(GRID_COLUMNS * GRID_ROWS).fill(1)
  for (const fill of fills) {
    const value = fill.url ? await imageLightness(fill.url) : fill.value
    for (let row = 0; row < GRID_ROWS; row += 1) {
      const y = (row + 0.5) / GRID_ROWS
      if (y < fill.top || y > fill.bottom) continue
      for (let column = 0; column < GRID_COLUMNS; column += 1) {
        const x = (column + 0.5) / GRID_COLUMNS
        if (x >= fill.left && x <= fill.right) cells[row * GRID_COLUMNS + column] = value
      }
    }
  }
  cells.sort((a, b) => a - b)
  return cells[Math.floor(cells.length / 2)]
}

/** 一页换成主题配色（先还原之前的换色）。先读完全部计算样式再统一写入：写入后继承来的颜色会变。 */
async function themePage(page, palette, isCurrent) {
  restoreOfficeTheme(page)
  if (palette.dark && (await pageLightness(page)) < DARK_PAGE_LIGHTNESS) {
    if (isCurrent()) page.setAttribute(PAGE_STATE, 'original')
    return
  }
  if (!isCurrent()) return
  const { width, height } = page.getBoundingClientRect()
  const context = { filter: coursewareFilter(palette), matrix: palette.matrix, pageArea: width * height }
  const elements = [page, ...page.querySelectorAll('*')]
  const plans = elements.map(element => plan(element, getComputedStyle(element), context))
  elements.forEach((element, index) => {
    if (!plans[index].length) return
    const original = plans[index].map(([property, , computed]) => [
      property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property), computed,
    ])
    for (const [property, value] of plans[index]) element.style.setProperty(property, value, 'important')
    element.setAttribute(ORIGINAL, JSON.stringify(original))
  })
  page.setAttribute(PAGE_STATE, 'themed')
}

/**
 * 按配色换色或还原一组页面（palette 为 null 时还原）。离视口近的页先处理，每几页让出一次主线程；
 * `isCurrent()` 变为 false（又换了设置或主题）时停下，交给新的一轮。
 */
export async function themeOfficePages(pages, palette, isCurrent) {
  const middle = window.innerHeight / 2
  const ordered = pages.map((page) => {
    const rect = page.getBoundingClientRect()
    return { page, distance: Math.abs(rect.top + rect.height / 2 - middle) }
  }).sort((a, b) => a.distance - b.distance).map(item => item.page)
  for (let index = 0; index < ordered.length; index += 1) {
    if (!isCurrent()) return
    if (palette) await themePage(ordered[index], palette, isCurrent)
    else restoreOfficeTheme(ordered[index])
    if ((index + 1) % PAGES_PER_SLICE === 0) await new Promise(resolve => setTimeout(resolve))
  }
}
