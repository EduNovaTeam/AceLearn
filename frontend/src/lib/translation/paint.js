// 原位译文的底色与字色（PDF）：页面是一张位图，译文要先盖住原文。取文本块外圈像素的中位色作底色，
// 框内与底色相差最大的一批像素的平均色作字色；外圈有两条以上的边大部分偏离底色（渐变、照片）时标记 busy，
// 改用几乎不透明的模糊底（只有一侧挨着装饰线、色块时仍是纯色底）。

const distance = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 255
}

const css = ([r, g, b]) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`

/** 外圈像素与底色相差超过它算作偏离。 */
const RING_DISTANCE = 48
/** 一条边上偏离底色的像素超过这个比例，这条边算作不是纯色。 */
const SIDE_SHARE = 0.5
/** 与底色相差超过它的像素算作文字笔画。 */
const INK_DISTANCE = 90

/**
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} image 文本块（含外圈留白）的位图区域
 * @returns {{ background: string, color: string, busy: boolean }}
 */
export function blockPaint({ data, width, height }) {
  const pixel = (x, y) => {
    const index = (y * width + x) * 4
    return [data[index], data[index + 1], data[index + 2]]
  }
  const step = Math.max(1, Math.floor((width + height) / 120))
  const sides = [[], [], [], []]
  for (let x = 0; x < width; x += step) { sides[0].push(pixel(x, 0)); sides[1].push(pixel(x, height - 1)) }
  for (let y = 0; y < height; y += step) { sides[2].push(pixel(0, y)); sides[3].push(pixel(width - 1, y)) }
  const ring = sides.flat()
  const background = [0, 1, 2].map(channel => median(ring.map(color => color[channel])))
  const busySides = sides.filter(side => side.filter(color => distance(color, background) > RING_DISTANCE).length > side.length * SIDE_SHARE)
  const busy = busySides.length >= 2

  const ink = []
  const inner = Math.max(1, Math.floor(Math.sqrt((width * height) / 2000)))
  for (let y = 1; y < height - 1; y += inner) {
    for (let x = 1; x < width - 1; x += inner) {
      const color = pixel(x, y)
      const gap = distance(color, background)
      if (gap > INK_DISTANCE) ink.push([gap, color])
    }
  }
  let color
  if (ink.length) {
    ink.sort((a, b) => b[0] - a[0])
    const strongest = ink.slice(0, Math.max(1, Math.ceil(ink.length * 0.3)))
    color = [0, 1, 2].map(channel => strongest.reduce((sum, [, value]) => sum + value[channel], 0) / strongest.length)
  } else {
    const light = 0.299 * background[0] + 0.587 * background[1] + 0.114 * background[2] > 140
    color = light ? [17, 17, 17] : [245, 245, 245]
  }
  return { background: css(background), color: css(color), busy }
}
