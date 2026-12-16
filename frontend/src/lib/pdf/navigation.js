import { clamp, clampZoom, fitWidth, pairedBase, revealTop, SIDE_PADDING, TOP_PADDING } from '../layout/preview.js'

/** Explicit PDF page indices are zero-based. The reader, its history and persisted pages are one-based. */
export async function resolveDestination(pdf, dest) {
  const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
  if (!Array.isArray(explicit) || !explicit[1]?.name) return null
  const ref = explicit[0]
  let number
  if (Number.isInteger(ref)) number = ref + 1
  else if (ref && Number.isInteger(ref.num) && Number.isInteger(ref.gen)) {
    number = pdf.cachedPageNumber(ref) ?? (await pdf.getPageIndex(ref)) + 1
  }
  if (!Number.isInteger(number) || number < 1 || number > pdf.numPages) return null
  const page = await pdf.getPage(number)
  return { number, viewport: page.getViewport({ scale: 1 }), explicit }
}

/** Map a destination to the *displayed* page, including its CropBox, rotation and UserUnit.
 * Keep the target as page fractions until Vue has placed the newly scaled column(s). */
export function destinationView({ number, viewport, explicit }, { size, base, paired, zoom }) {
  const [, { name }, a, b, c, d] = explicit
  const { width, height, viewBox } = viewport
  const [left, , , top] = viewBox
  const fit = paired ? pairedBase(fitWidth(size.width)) : fitWidth(size.width)
  const available = Math.max(1, size.height - TOP_PADDING * 2)
  const unit = paired ? pairedBase(base) : base
  let targetWidth, point
  switch (name) {
    case 'XYZ':
      if (Number.isFinite(c) && c > 0) targetWidth = width * c * (96 / 72)
      if (a != null || b != null) point = viewport.convertToViewportPoint(a ?? left, b ?? top)
      break
    case 'Fit': case 'FitB':
      targetWidth = Math.min(fit, available * width / height)
      break
    case 'FitH': case 'FitBH':
      targetWidth = fit
      if (Number.isFinite(a)) point = viewport.convertToViewportPoint(left, a)
      break
    case 'FitV': case 'FitBV':
      targetWidth = available * width / height
      if (Number.isFinite(a)) point = viewport.convertToViewportPoint(a, top)
      break
    case 'FitR': {
      if (![a, b, c, d].every(Number.isFinite) || a === c || b === d) return null
      const [x1, y1] = viewport.convertToViewportPoint(a, b)
      const [x2, y2] = viewport.convertToViewportPoint(c, d)
      targetWidth = width * Math.min(fit / Math.abs(x2 - x1), available / Math.abs(y2 - y1))
      point = [Math.min(x1, x2), Math.min(y1, y2)]
      break
    }
    default: return null
  }
  return {
    page: number,
    zoom: targetWidth ? clampZoom(targetWidth / unit) : zoom,
    x: point && a != null ? clamp(point[0] / width, 0, 1) : null,
    y: point ? clamp(point[1] / height, 0, 1) : null,
  }
}

export function destinationScroll(target, box, size, scrollLeft) {
  const left = target.x == null ? scrollLeft : box.left + target.x * box.width - SIDE_PADDING
  const top = target.y == null ? revealTop(box, size.height) : box.top + target.y * box.height - TOP_PADDING
  return { left, top }
}

/** Preserve physical numbers for chat, shortcuts and saved state. Only the page picker accepts printed labels. */
export function pageFromInput(value, labels, count) {
  const input = value.trim()
  if (!input) return 0
  if (/^\d+$/.test(input)) {
    const number = Number(input)
    if (number >= 1 && number <= count) return number
  }
  return labels.indexOf(input) + 1
}

/** Cross-document files, custom protocols and automatic launches are never followed. */
export function webLink(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null
  const parsed = URL.parse(url)
  return parsed && parsed.origin !== location.origin ? parsed.href : null
}
