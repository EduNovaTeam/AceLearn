import { locale as activeLocale } from '../i18n/Index.js'
const DISPLAY_TIME_ZONE = 'Asia/Shanghai'
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i
const formatters = new Map()

/** API timestamps without an offset are UTC; numbers are epoch milliseconds. */
export function parseUtcDate(value) {
  if (value === null || value === undefined || value === '') return null
  let normalized = value
  if (typeof value === 'string') {
    normalized = value.trim()
    if (DATE_ONLY.test(normalized)) {
      normalized += 'T00:00:00Z'
    } else if (ISO_DATE_TIME.test(normalized)) {
      normalized = normalized.replace(' ', 'T')
      if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) normalized += 'Z'
    } else {
      return null
    }
  } else if (!(value instanceof Date) && typeof value !== 'number') {
    return null
  }
  const date = new Date(normalized)
  return Number.isFinite(date.getTime()) ? date : null
}

function renderDate(value, options, dateOnly) {
  const { locale = activeLocale.value, placeholder = '—', format, ...intlOptions } = options
  const date = parseUtcDate(value)
  if (!date) return placeholder
  const calendarLabel = typeof value === 'string' && DATE_ONLY.test(value.trim())
  if (calendarLabel) return value.trim()
  const settings = {
    year: 'numeric', month: '2-digit', day: '2-digit',
    ...(!dateOnly ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' } : {}),
    ...intlOptions,
    timeZone: DISPLAY_TIME_ZONE,
  }
  if (format === 'iso') {
    const parts = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      ...(!dateOnly ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' } : {}),
      timeZone: DISPLAY_TIME_ZONE,
    }).formatToParts(date)
    const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]))
    const label = `${fields.year}-${fields.month}-${fields.day}`
    return dateOnly ? label : `${label} ${fields.hour}:${fields.minute}:${fields.second}`
  }
  const key = JSON.stringify([locale, settings])
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, settings)
    formatters.set(key, formatter)
  }
  return formatter.format(date)
}

/** Fixed UTC+8 display. { format: 'iso' } returns a date-picker wall-clock label. */
export function formatDateTime(value, options = {}) {
  return renderDate(value, options, false)
}

export function formatDate(value, options = {}) {
  return renderDate(value, options, true)
}
