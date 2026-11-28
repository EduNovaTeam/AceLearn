// 文件预览区几何：整份讲义的页面纵向排成一列、水平居中，普通滚动阅读（不是画布：没有平移世界、
// 点阵与文档拖动）。缩放 100% = 打开课件（或点击百分比）时页面宽度铺满预览区（两侧各留 SIDE_PADDING）；
// 之后预览区变宽变窄不改变页面大小，只有缩放会。内容坐标即滚动内容内的 CSS 像素，
// 滚动位置 = 视口左上角在内容中的坐标。

export const MIN_ZOOM = 0.2
export const MAX_ZOOM = 4
export const PAGE_GAP = 16
export const SIDE_PADDING = 24
/** Clears the floating zoom bubble (top 12px + 34px) so it never covers the first page at rest. */
export const TOP_PADDING = 60
export const BOTTOM_PADDING = 24
const MIN_PAGE_WIDTH = 120
const A4_RATIO = 1.414

export const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
export const clampZoom = (zoom) => clamp(Number.isFinite(zoom) ? zoom : 1, MIN_ZOOM, MAX_ZOOM)

/** Page width that fills a preview `viewWidth` px wide: the 100% width. */
export function fitWidth(viewWidth) {
  return Math.max(MIN_PAGE_WIDTH, Math.round(viewWidth - SIDE_PADDING * 2))
}

/** Page width at `zoom` relative to the 100% width `base`. */
export function pageWidthAt(base, zoom) {
  return Math.max(MIN_PAGE_WIDTH, Math.round(base * clampZoom(zoom)))
}

/**
 * @typedef {{ left: number, top: number, width: number, height: number }} Box
 * @typedef {{ pages: Box[], width: number, height: number }} Column page boxes relative to the column
 */

/** PDF pages from their aspect ratios (height / width), one below the other. @returns {Column} */
export function stackPages(ratios, pageWidth) {
  let top = 0
  const pages = ratios.map((ratio, index) => {
    const height = pageWidth * (Number.isFinite(ratio) && ratio > 0 ? ratio : A4_RATIO)
    const box = { left: 0, top, width: pageWidth, height }
    top += height + (index < ratios.length - 1 ? PAGE_GAP : 0)
    return box
  })
  return { pages, width: pageWidth, height: top }
}

/** Office pages: the rendered container's natural layout scaled so its width is `pageWidth`. @returns {Column} */
export function scaleColumn(natural, pageWidth) {
  const scale = natural.width ? pageWidth / natural.width : 1
  return {
    pages: natural.pages.map(page => ({
      left: page.left * scale, top: page.top * scale, width: page.width * scale, height: page.height * scale,
    })),
    width: pageWidth,
    height: natural.height * scale,
  }
}

/**
 * Places the column in the scroll content of a `view` ({ width, height }): centred horizontally
 * (SIDE_PADDING from the left once it is wider than the view). Above the first page and below the
 * last one there is enough room for their centres to reach the middle of the view, so automatic focus
 * can land on every page; at least TOP_PADDING above (clears the bubble) and BOTTOM_PADDING below.
 */
export function placeColumn(column, view) {
  const width = Math.max(view.width, column.width + SIDE_PADDING * 2)
  const left = (width - column.width) / 2
  const first = column.pages[0], last = column.pages.at(-1)
  const top = Math.max(TOP_PADDING, first ? (view.height - first.height) / 2 - first.top : 0)
  const bottom = Math.max(BOTTOM_PADDING, last ? (view.height - last.height) / 2 - (column.height - last.top - last.height) : 0)
  return {
    left,
    top,
    width,
    height: top + column.height + bottom,
    pages: column.pages.map(page => ({ ...page, left: page.left + left, top: page.top + top })),
  }
}

/** The page whose centre is nearest the vertical centre of the view (1 without pages or a measured view). */
export function centerPage(pages, scrollTop, viewHeight) {
  if (!pages.length || !viewHeight) return 1
  const middle = scrollTop + viewHeight / 2
  let best = 1, distance = Infinity
  pages.forEach((page, index) => {
    const gap = Math.abs(page.top + page.height / 2 - middle)
    if (gap < distance) { distance = gap; best = index + 1 }
  })
  return best
}

/** Page under a content point, or 0. */
export function pageAt(pages, point) {
  return pages.findIndex(page => point.x >= page.left && point.x <= page.left + page.width
    && point.y >= page.top && point.y <= page.top + page.height) + 1
}

/** Page whose vertical band contains a content y (the gap below a page belongs to it), or 0. */
export function pageBandAt(pages, y) {
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index], next = pages[index + 1]
    if (y >= page.top && y < (next ? next.top : page.top + page.height)) return index + 1
  }
  return 0
}

/** Scroll top that centres a page vertically, or puts its top just below the bubble when it is taller than the view. */
export function revealTop(page, viewHeight) {
  return page.height <= viewHeight - TOP_PADDING
    ? page.top + page.height / 2 - viewHeight / 2
    : page.top - TOP_PADDING
}

/**
 * Relative position of a content point on the page band under it, so the same spot can be found
 * again after the pages are laid out at another width.
 * @returns {{ page: number, x: number, y: number }|null}
 */
export function anchorAt(pages, point) {
  const page = pageBandAt(pages, point.y) || (pages.length && point.y >= pages.at(-1).top ? pages.length : 0)
  const box = pages[page - 1]
  if (!box) return null
  return { page, x: (point.x - box.left) / box.width, y: (point.y - box.top) / box.height }
}

/** Content point of an anchor in the current layout, or null when its page is gone. */
export function anchorPoint(pages, anchor) {
  const box = anchor && pages[anchor.page - 1]
  return box ? { x: box.left + anchor.x * box.width, y: box.top + anchor.y * box.height } : null
}
