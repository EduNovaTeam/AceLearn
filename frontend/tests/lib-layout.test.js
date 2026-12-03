import { describe, expect, it } from 'vitest'
import {
  CHAT_PANEL, COLLAPSED_SLOT, EXPLANATION_PANEL, PREVIEW_MIN, panelLayout, panelPreferences,
} from '@/lib/layout/panels.js'
import {
  anchorAt, anchorPoint, BOTTOM_PADDING, centerPage, fitWidth, pairedBase, pageAt, pageBandAt, pageWidthAt, placeColumn,
  revealTop, scaleColumn, SIDE_PADDING, stackPages, TOP_PADDING, zoomPercent,
} from '@/lib/layout/preview.js'

const open = (width) => ({ collapsed: false, width })
const closed = (width) => ({ collapsed: true, width })
const previewWidth = (area, layout) => area - layout.explanation.slot - layout.chat.slot

describe('side panel preferences', () => {
  it('defaults and clamps each panel to its own range', () => {
    expect(panelPreferences(null, CHAT_PANEL)).toEqual({ collapsed: false, width: 400 })
    expect(panelPreferences(null, EXPLANATION_PANEL)).toEqual({ collapsed: false, width: 380 })
    expect(panelPreferences({ collapsed: 'yes', width: 9999 }, CHAT_PANEL)).toEqual({ collapsed: false, width: 720 })
    expect(panelPreferences({ collapsed: true, width: 10 }, EXPLANATION_PANEL)).toEqual({ collapsed: true, width: 280 })
  })
})

describe('three-column layout', () => {
  it('keeps both preferred widths when the area holds them; the columns touch without gaps', () => {
    const layout = panelLayout(1300, open(380), open(400))
    expect(layout.explanation).toMatchObject({ width: 380, slot: 380 })
    expect(layout.chat).toMatchObject({ width: 400, slot: 400 })
    expect(previewWidth(1300, layout)).toBe(520)
    // Drag limits leave the preview its minimum next to the other column as it is now.
    expect(1300 - layout.explanation.slot - layout.chat.max).toBe(PREVIEW_MIN)
    expect(1300 - layout.chat.slot - layout.explanation.max).toBe(PREVIEW_MIN)
  })

  it('narrows the explanation column first, then the chat, so the preview keeps its minimum', () => {
    const narrow = panelLayout(1050, open(380), open(400))
    expect(narrow.chat.width).toBe(400)
    expect(narrow.explanation.width).toBe(1050 - 400 - PREVIEW_MIN)
    expect(previewWidth(1050, narrow)).toBe(PREVIEW_MIN)

    const tight = panelLayout(1000, open(640), open(720))
    expect(tight.explanation.width).toBe(EXPLANATION_PANEL.min)
    expect(tight.chat.width).toBe(1000 - EXPLANATION_PANEL.min - PREVIEW_MIN)
    expect(previewWidth(1000, tight)).toBe(PREVIEW_MIN)
    expect(tight.chat.width).toBeLessThanOrEqual(tight.chat.max)
  })

  it('gives a collapsed column only its 44px strip and its room to the preview', () => {
    const layout = panelLayout(1200, closed(380), closed(400))
    expect(layout.explanation.slot).toBe(COLLAPSED_SLOT)
    expect(layout.chat.slot).toBe(COLLAPSED_SLOT)
    expect(previewWidth(1200, layout)).toBe(1200 - COLLAPSED_SLOT * 2)
    // The remembered widths survive collapsing.
    expect(layout.explanation.width).toBe(380)
    expect(layout.chat.width).toBe(400)
  })

  it('does not limit panels before the area is measured', () => {
    expect(panelLayout(0, open(640), open(720))).toMatchObject({ explanation: { width: 640 }, chat: { width: 720 } })
  })
})

describe('preview pages', () => {
  it('takes 100% as the width filling the preview and scales pages from it', () => {
    expect(fitWidth(848)).toBe(800)
    expect(fitWidth(60)).toBe(120)
    expect(pageWidthAt(800, 1)).toBe(800)
    expect(pageWidthAt(800, 0.5)).toBe(400)
    expect(pageWidthAt(800, 99)).toBe(3200)
  })

  it('counts the percentage against the preview as it is now, so resizing only changes the number', () => {
    // 打开时：页宽就是铺满宽度。
    expect(zoomPercent(800, 848)).toBe(100)
    // 页宽不变、预览区变宽 / 变窄：百分比重新计算。
    expect(zoomPercent(800, 1648)).toBe(50)
    expect(zoomPercent(800, 448)).toBe(200)
    expect(zoomPercent(1200, 1248)).toBe(100)
    // 两列对照：参照是每列的 100% 宽度（两列加间距铺满）。
    expect(zoomPercent(pairedBase(fitWidth(848)), 848, true)).toBe(100)
    // 两列时那 16px 间距不按比例缩放，所以是 49% 而不是正好 50%。
    expect(zoomPercent(pairedBase(fitWidth(848)), 1648, true)).toBe(49)
    // 还没测量、或没有页面时按 100%。
    expect(zoomPercent(800, 0)).toBe(100)
    expect(zoomPercent(0, 848)).toBe(100)
  })

  it('stacks PDF pages with a gap and falls back to A4 for a missing ratio', () => {
    expect(stackPages([0.5, 1], 400)).toEqual({
      pages: [{ left: 0, top: 0, width: 400, height: 200 }, { left: 0, top: 216, width: 400, height: 400 }],
      width: 400,
      height: 616,
    })
    expect(stackPages([NaN], 100).pages[0].height).toBeCloseTo(141.4)
    expect(stackPages([], 400)).toEqual({ pages: [], width: 400, height: 0 })
  })

  it('scales office pages from their rendered layout', () => {
    const natural = { width: 1000, height: 1300, pages: [{ left: 50, top: 40, width: 900, height: 600 }] }
    expect(scaleColumn(natural, 500)).toEqual({ pages: [{ left: 25, top: 20, width: 450, height: 300 }], width: 500, height: 650 })
  })

  it('centres the column and leaves room to centre the first and the last page', () => {
    const placed = placeColumn(stackPages([0.5, 0.5], 400), { width: 1000, height: 800 })
    expect(placed.left).toBe(300)
    expect(placed.pages[0]).toEqual({ left: 300, top: 300, width: 400, height: 200 })
    // At scroll 0 the first page is centred; at the end of the content the last one is.
    expect(placed.pages[0].top + placed.pages[0].height / 2).toBe(400)
    const last = placed.pages[1]
    expect(placed.height - (last.top + last.height / 2)).toBe(400)

    // Pages taller than the view: only the bubble clearance above and the bottom padding below.
    const tall = placeColumn(stackPages([3, 3], 400), { width: 1000, height: 800 })
    expect(tall.pages[0].top).toBe(TOP_PADDING)
    expect(tall.height).toBe(TOP_PADDING + 2416 + BOTTOM_PADDING)

    // Zoomed wider than the view: scrolls horizontally with the side padding.
    const wide = placeColumn(stackPages([2], 1200), { width: 1000, height: 800 })
    expect(wide).toMatchObject({ left: SIDE_PADDING, width: 1200 + SIDE_PADDING * 2 })
  })
})

describe('preview focus and navigation', () => {
  const pages = placeColumn(stackPages([0.5, 0.5, 0.5], 800), { width: 848, height: 600 }).pages

  it('focuses the page nearest the middle of the view', () => {
    expect(centerPage(pages, 0, 600)).toBe(1)
    expect(centerPage(pages, revealTop(pages[1], 600), 600)).toBe(2)
    expect(centerPage(pages, revealTop(pages[2], 600), 600)).toBe(3)
    expect(centerPage([], 0, 600)).toBe(1)
    expect(centerPage(pages, 0, 0)).toBe(1)
  })

  it('maps content points to pages; the gap below a page belongs to it', () => {
    const top = pages[0].top
    expect(pageAt(pages, { x: 30, y: top + 10 })).toBe(1)
    expect(pageAt(pages, { x: 10, y: top + 10 })).toBe(0)
    expect(pageBandAt(pages, top + 405)).toBe(1)
    expect(pageBandAt(pages, top + 420)).toBe(2)
    expect(pageBandAt(pages, 0)).toBe(0)
  })

  it('top-aligns a page taller than the view below the bubble', () => {
    const tall = { left: 0, top: 900, width: 800, height: 1200 }
    expect(revealTop(tall, 600)).toBe(900 - TOP_PADDING)
  })

  it('finds the same spot on a page after a relayout at another width', () => {
    const anchor = anchorAt(pages, { x: pages[1].left + 200, y: pages[1].top + 100 })
    expect(anchor).toEqual({ page: 2, x: 0.25, y: 0.25 })
    const wider = placeColumn(stackPages([0.5, 0.5, 0.5], 1600), { width: 1648, height: 600 }).pages
    expect(anchorPoint(wider, anchor)).toEqual({ x: wider[1].left + 400, y: wider[1].top + 200 })
    expect(anchorPoint(wider.slice(0, 1), anchor)).toBeNull()
  })
})
