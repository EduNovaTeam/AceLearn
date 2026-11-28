// Color utilities for the Nowledge theme system. These helpers translate
// between hex / rgba and compute mixes + readable foregrounds so each theme
// only needs to declare ~11 core colors and we derive every secondary token
// (glass overlays, callouts, canvas tags, etc.) from them.

const HEX_RE = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

export function parseColor(input) {
  if (input == null) return null
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  // rgba()/rgb()
  const rgbMatch = trimmed.match(/^rgba?\(([^)]+)\)$/i)
  if (rgbMatch) {
    const parts = rgbMatch[1].split(',').map((s) => s.trim())
    const r = clamp255(Number(parts[0]))
    const g = clamp255(Number(parts[1]))
    const b = clamp255(Number(parts[2]))
    const a = parts[3] != null ? clamp01(Number(parts[3])) : 1
    if ([r, g, b].some(Number.isNaN)) return null
    return { r, g, b, a }
  }
  const m = trimmed.match(HEX_RE)
  if (!m) return null
  let hex = m[1]
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('')
  if (hex.length === 4) hex = hex.split('').map((c) => c + c).join('')
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
  return { r, g, b, a }
}

function clamp255(v) { return Math.min(255, Math.max(0, v | 0)) }
function clamp01(v) { return Math.min(1, Math.max(0, Number(v) || 0)) }

export function toHex(color) {
  const c = typeof color === 'string' ? parseColor(color) : color
  if (!c) return '#000000'
  const r = c.r.toString(16).padStart(2, '0')
  const g = c.g.toString(16).padStart(2, '0')
  const b = c.b.toString(16).padStart(2, '0')
  return `#${r}${g}${b}`
}

export function withAlpha(color, alpha) {
  const c = typeof color === 'string' ? parseColor(color) : color
  if (!c) return color
  const a = clamp01(alpha)
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${round(a, 3)})`
}

function round(v, p) { const k = 10 ** p; return Math.round(v * k) / k }

// Linear blend in sRGB. ratio = 0 → all base, 1 → all overlay.
export function mix(base, overlay, ratio) {
  const a = typeof base === 'string' ? parseColor(base) : base
  const b = typeof overlay === 'string' ? parseColor(overlay) : overlay
  if (!a || !b) return typeof base === 'string' ? base : '#000000'
  const t = clamp01(ratio)
  const r = Math.round(a.r * (1 - t) + b.r * t)
  const g = Math.round(a.g * (1 - t) + b.g * t)
  const bl = Math.round(a.b * (1 - t) + b.b * t)
  return toHex({ r, g, b: bl, a: 1 })
}

// WCAG relative luminance.
export function luminance(color) {
  const c = typeof color === 'string' ? parseColor(color) : color
  if (!c) return 0
  const f = (v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
}

// Pick a readable foreground (#fafafa / #18181b) for a given background.
export function readableOn(bg) {
  return luminance(bg) > 0.5 ? '#18181b' : '#fafafa'
}

// Lighten / darken (mix with white / black).
export function lighten(color, ratio) { return mix(color, '#ffffff', ratio) }
export function darken(color, ratio) { return mix(color, '#000000', ratio) }
