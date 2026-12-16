// PDF 页面的文本块：把 pdf.js getTextContent() 的文字片段按行、再按段落合并，得到「一键翻译」逐块翻译、
// 原位覆盖译文的单位。坐标是页面的比例（0～1，左上角为原点），与缩放无关；字号是相对页宽的比例。
// 旋转的文字（竖排、斜放）不参与翻译，保持原样。

/** pdf.js Util.transform：两个 [a, b, c, d, e, f] 仿射矩阵相乘。 */
export function multiply(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ]
}

/** 字形相对字号的上下伸展（基线以上 0.86、以下 0.24），用来由基线估出文字框。 */
const ASCENT = 0.86
const DESCENT = 0.24
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/
/** 列表项、编号开头的行另起一块（不和上一行合并成一段）。 */
const MARKER = /^\s*(?:[•●○◦▪■□◆◇►▶➢✓✔·*\-–—]|\(?\d{1,3}[.)、）]|[（(]\d{1,3}[)）]|[a-zA-Z][.)]\s|[ivxIVX]{1,4}[.)]|[一二三四五六七八九十]{1,3}、|第[一二三四五六七八九十\d]{1,3}[章节部分])/

function joinText(left, right) {
  if (!left) return right
  if (!right) return left
  const last = left.at(-1), first = right[0]
  if (last === '-' && /[a-z]/.test(first) && /[A-Za-z]-$/.test(left)) return left.slice(0, -1) + right
  if (/\s/.test(last) || /\s/.test(first) || CJK.test(last) || CJK.test(first)) return left + right
  return `${left} ${right}`
}

/**
 * 文字片段 → 行。片段换行（hasEOL）、基线错开半个字号以上、向左回退或向右跳过 3 个字号以上（表格的下一格、
 * 另一栏）都另起一行。
 */
function lines(items, viewport) {
  const result = []
  // PDF.js reports item.width in user space; the viewport includes the document's /UserUnit.
  const widthScale = Math.hypot(viewport.transform[0], viewport.transform[1])
  let line = null, ended = true
  for (const item of items) {
    if (typeof item?.str !== 'string') continue
    if (item.dir === 'ttb') {
      ended = true
      continue
    }
    const text = item.str
    if (!text.trim()) {
      if (line && text) line.text += ' '
      if (item.hasEOL) ended = true
      continue
    }
    const tx = multiply(viewport.transform, item.transform)
    const size = Math.hypot(tx[2], tx[3])
    const rotated = Math.abs(tx[1]) > size * 0.02 || Math.abs(tx[2]) > size * 0.02 || tx[0] <= 0
    if (!size || rotated) {
      ended = true
      continue
    }
    const left = tx[4], baseline = tx[5], right = left + Math.max(0, Number(item.width) || 0) * widthScale
    const sameLine = line && !ended && Math.abs(baseline - line.baseline) < Math.max(size, line.size) * 0.5
      && left >= line.right - line.size * 0.5 && left - line.right < Math.max(size, line.size) * 3
    if (sameLine) {
      const gap = left - line.right
      line.text = gap > line.size * 0.25 ? joinText(line.text, text) : line.text + text
      line.right = Math.max(line.right, right)
      line.size = Math.max(line.size, size)
      line.top = Math.min(line.top, baseline - size * ASCENT)
      line.bottom = Math.max(line.bottom, baseline + size * DESCENT)
    } else {
      line = { text, left, right, baseline, size, top: baseline - size * ASCENT, bottom: baseline + size * DESCENT }
      result.push(line)
    }
    ended = Boolean(item.hasEOL)
  }
  return result.map(item => ({ ...item, text: item.text.replace(/\s+/g, ' ').trim() })).filter(item => item.text)
}

/** 下一行能否并入当前段：字号相近、紧接在下方、左右有重叠，且不是新的列表项，上一行也没有提前结束。 */
function continues(block, line) {
  const last = block.lines.at(-1)
  const size = Math.max(block.size, line.size)
  if (Math.max(block.size, line.size) / Math.min(block.size, line.size) > 1.25) return false
  if (line.top < last.top + last.size * 0.5 || line.top - block.bottom > size * 0.6) return false
  if (line.left >= block.right || line.right <= block.left || Math.abs(line.left - block.left) > size * 4) return false
  if (MARKER.test(line.text)) return false
  // 上一行明显没写满（段落的最后一行）：下一行是新的一段。
  const width = block.right - block.left
  return block.lines.length === 1 || last.right >= block.right - Math.max(width * 0.15, size * 2)
}

/**
 * @typedef {{ text: string, x: number, y: number, width: number, height: number, size: number,
 *   align: 'left'|'center' }} PdfBlock 位置与大小为页面宽高的比例，size 为字号 / 页宽
 * @param {Array<{ str?: string, dir?: string, transform?: number[], width?: number, hasEOL?: boolean }>} items getTextContent().items
 * @param {{ width: number, height: number, transform: number[] }} viewport scale 1 的视口
 * @returns {PdfBlock[]}
 */
export function pdfBlocks(items, viewport) {
  const blocks = []
  let block = null
  for (const line of lines(items, viewport)) {
    if (block && continues(block, line)) {
      block.lines.push(line)
      block.text = joinText(block.text, line.text)
      block.left = Math.min(block.left, line.left)
      block.right = Math.max(block.right, line.right)
      block.bottom = Math.max(block.bottom, line.bottom)
      block.size = Math.max(block.size, line.size)
      continue
    }
    block = { lines: [line], text: line.text, left: line.left, right: line.right, top: line.top, bottom: line.bottom, size: line.size }
    blocks.push(block)
  }
  const { width, height } = viewport
  return blocks.map((item) => {
    const centres = item.lines.map(line => (line.left + line.right) / 2)
    const centred = item.lines.length > 1
      && item.lines.some(line => Math.abs(line.left - item.left) > item.size)
      && centres.every(centre => Math.abs(centre - centres[0]) < item.size)
    return {
      text: item.text,
      x: item.left / width,
      y: item.top / height,
      width: (item.right - item.left) / width,
      height: (item.bottom - item.top) / height,
      size: item.size / width,
      align: centred ? 'center' : 'left',
    }
  })
}
