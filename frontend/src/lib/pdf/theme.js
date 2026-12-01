// PDF 页面画布的「课件使用主题配色」：页面渲染完成后对画布原地套主题滤镜（lib/documents/theme-colors.js），
// 再把面积不到半页的图片按原样画回去；深色主题下本来就是深色的页不变。给模型的页面图片另外渲染，不经过这里。
import { coursewareFilter, DARK_PAGE_LIGHTNESS, imageQuads, LARGE_IMAGE_SHARE, medianLightness } from '../documents/theme-colors.js'

const SAMPLE_SIZE = 24

/** 画布内容的亮度中位数（缩小到 24×24 采样）。 */
function canvasLightness(canvas) {
  const sample = document.createElement('canvas')
  sample.width = SAMPLE_SIZE
  sample.height = SAMPLE_SIZE
  const context = sample.getContext('2d', { willReadFrequently: true })
  context.drawImage(canvas, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
  return medianLightness(context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data)
}

/**
 * @param {HTMLCanvasElement} canvas 已渲染好的页面
 * @param {ReturnType<typeof import('../documents/theme-colors.js').coursewarePalette>} palette
 * @param {ArrayLike<number> | null} coordinates pdf.js 记录的图片位置（render 的 recordImages）
 * @returns {'themed' | 'original'} 换了色，或因为是深色页保持原样
 */
export function themePdfCanvas(canvas, palette, coordinates) {
  if (palette.dark && canvasLightness(canvas) < DARK_PAGE_LIGHTNESS) return 'original'
  const { width, height } = canvas
  const kept = imageQuads(coordinates).filter(quad => quad.share < LARGE_IMAGE_SHARE)
  let original = null
  if (kept.length) {
    original = document.createElement('canvas')
    original.width = width
    original.height = height
    original.getContext('2d').drawImage(canvas, 0, 0)
  }
  const context = canvas.getContext('2d')
  context.save()
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.globalAlpha = 1
  context.globalCompositeOperation = 'source-over'
  context.filter = coursewareFilter(palette)
  context.drawImage(canvas, 0, 0)
  context.filter = 'none'
  for (const { points } of kept) {
    context.save()
    context.beginPath()
    points.forEach(([x, y], index) => (index ? context.lineTo(x * width, y * height) : context.moveTo(x * width, y * height)))
    context.closePath()
    context.clip()
    context.drawImage(original, 0, 0)
    context.restore()
  }
  context.restore()
  if (original) {
    original.width = 0
    original.height = 0
  }
  return 'themed'
}
