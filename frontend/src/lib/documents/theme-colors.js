// 「课件使用主题配色」（BETA）：把课件的颜色映射到当前主题。白色变成主题的页面底色（surface），黑色变成主题的文字色。
// 浅色主题逐通道线性映射；深色主题先反转亮度、再用 CSS hue-rotate(180deg) 的矩阵把色相转回来，红仍是红、蓝仍是蓝。
// 两种情况都是同一个仿射变换，所以 SVG feColorMatrix（PDF 画布、PPT 图表、大图片）与逐个颜色换算（PPT / Word 的样式）
// 得到的颜色一致。本文件只做颜色计算与滤镜定义，不碰课件 DOM。
import { parseColor } from '@/theme/ColorUtils.js'

export const FILTER_ID = 'deckrush-courseware-theme'
/** 占页面面积这个比例以上的图片（背景、扫描件）跟着换色，更小的保持原样。 */
export const LARGE_IMAGE_SHARE = 0.5
/** 亮度（sRGB 加权，0～1）低于此值的页算深色页：深色主题下保持原样。 */
export const DARK_PAGE_LIGHTNESS = 0.45

/** CSS filter hue-rotate(180deg) 的矩阵（Filter Effects 规范的系数）；每行和为 1，灰色不变。 */
const HUE_ROTATE_180 = [
  [-0.574, 1.43, 0.144],
  [0.426, 0.43, 0.144],
  [0.426, 1.43, -0.856],
]

/**
 * 3×4 仿射矩阵（0～1 色值）：`out[c] = Σ m[c][j]·in[j] + m[c][3]`。
 * 浅色：out = 文字色 + (底色 − 文字色)·in；深色：out = 文字色 − (文字色 − 底色)·H·(in)，H 为 hue-rotate(180deg)。
 */
export function themeMatrix(paper, ink, dark) {
  const p = [paper.r / 255, paper.g / 255, paper.b / 255]
  const k = [ink.r / 255, ink.g / 255, ink.b / 255]
  return [0, 1, 2].map((c) => {
    if (!dark) return [0, 1, 2].map(j => (j === c ? p[c] - k[c] : 0)).concat(k[c])
    return HUE_ROTATE_180[c].map(h => -(k[c] - p[c]) * h).concat(k[c])
  })
}

/**
 * 当前主题的课件配色；主题缺少底色或文字色时为 null（不换色）。
 * @param {{ key: string, scheme: string, tokens: Record<string, string> | null }} theme useThemeRuntime() 的状态
 */
export function coursewarePalette(theme) {
  const paper = parseColor(theme?.tokens?.bgElevated)
  const ink = parseColor(theme?.tokens?.textPrimary)
  if (!paper || !ink) return null
  const dark = theme.scheme === 'dark'
  return { key: `${theme.key}:${dark ? 'dark' : 'light'}`, dark, paper, ink, matrix: themeMatrix(paper, ink, dark) }
}

const channel = value => Math.min(255, Math.max(0, Math.round(value * 255)))

/** 按矩阵换算一个颜色（0～255 通道，alpha 不变）。 */
export function mapRgb(matrix, { r, g, b }) {
  const input = [r / 255, g / 255, b / 255]
  const [R, G, B] = matrix.map(row => row[0] * input[0] + row[1] * input[1] + row[2] * input[2] + row[3])
  return { r: channel(R), g: channel(G), b: channel(B) }
}

const CSS_COLOR = /rgba?\(([^)]*)\)/g

/** 换算一段计算后样式里的全部 rgb()/rgba() 颜色（颜色、渐变、阴影）；完全透明的保持不变。 */
export function mapCssColors(matrix, value) {
  return value.replace(CSS_COLOR, (whole) => {
    const color = parseColor(whole)
    if (!color || color.a === 0) return whole
    const { r, g, b } = mapRgb(matrix, color)
    return color.a < 1 ? `rgba(${r}, ${g}, ${b}, ${color.a})` : `rgb(${r}, ${g}, ${b})`
  })
}

/** 颜色的亮度（sRGB 加权平均，0～1）。 */
export function lightness({ r, g, b }) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

/** 一组像素（RGBA 字节）的亮度中位数：页面的主色调，少量文字或插图不影响判断。 */
export function medianLightness(data) {
  const values = []
  for (let index = 0; index + 3 < data.length; index += 4) {
    if (data[index + 3] < 128) continue
    values.push(lightness({ r: data[index], g: data[index + 1], b: data[index + 2] }))
  }
  if (!values.length) return 1
  values.sort((a, b) => a - b)
  return values[Math.floor(values.length / 2)]
}

/** feColorMatrix 的 values：三行颜色加一行原样的 alpha。 */
export function filterValues(matrix) {
  const round = value => Number(value.toFixed(5))
  return matrix.map(([a, b, c, offset]) => [a, b, c, 0, offset].map(round).join(' ')).concat('0 0 0 1 0').join(' ')
}

/**
 * 页面里共用的 SVG 滤镜：按当前配色更新后返回 CSS / canvas 可用的 `url(#…)`。
 * color-interpolation-filters 必须是 sRGB，否则浏览器会在线性空间里算，颜色对不上逐个换算的结果。
 */
export function coursewareFilter(palette) {
  let matrix = document.getElementById(`${FILTER_ID}-matrix`)
  if (!matrix) {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('width', '0')
    svg.setAttribute('height', '0')
    svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden'
    const filter = document.createElementNS(ns, 'filter')
    filter.id = FILTER_ID
    filter.setAttribute('color-interpolation-filters', 'sRGB')
    matrix = document.createElementNS(ns, 'feColorMatrix')
    matrix.id = `${FILTER_ID}-matrix`
    matrix.setAttribute('type', 'matrix')
    filter.append(matrix)
    svg.append(filter)
    document.body.append(svg)
  }
  const values = filterValues(palette.matrix)
  if (matrix.getAttribute('values') !== values) matrix.setAttribute('values', values)
  return `url(#${FILTER_ID})`
}

/**
 * pdf.js `imageCoordinates` 里每张图是 6 个数：平行四边形的一个角 A 与相邻的两个角 B、C（按画布宽高归一化）。
 * @returns {{ points: number[][], share: number }[]} 四个角（A、B、B+C−A、C）与占页面面积的比例
 */
export function imageQuads(coordinates) {
  const quads = []
  for (let index = 0; coordinates && index + 5 < coordinates.length; index += 6) {
    const [ax, ay, bx, by, cx, cy] = Array.from(coordinates.slice(index, index + 6))
    const share = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax))
    quads.push({ points: [[ax, ay], [bx, by], [bx + cx - ax, by + cy - ay], [cx, cy]], share })
  }
  return quads
}
