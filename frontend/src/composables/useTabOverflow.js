import { onBeforeUnmount, onMounted, onUpdated, reactive } from 'vue'

/** A strip can change length independently of the viewport (new tab, title or orientation). */
export function useTabOverflow(scroller, horizontal = () => true) {
  const fades = reactive({ start: false, end: false })
  function measure() {
    const el = scroller.value
    if (!el) return
    const row = horizontal()
    const offset = row ? el.scrollLeft : el.scrollTop
    const extent = row ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight
    // Scroll positions are fractional, while scrollWidth/Height are rounded.
    fades.start = extent > 1 && offset > 1
    fades.end = extent > 1 && extent - offset > 1
  }

  function onWheel(event) {
    const el = scroller.value
    if (!horizontal() || el.scrollWidth <= el.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
    event.preventDefault()
    el.scrollLeft += event.deltaY
  }

  let observer
  onMounted(() => {
    observer = new ResizeObserver(measure)
    observer.observe(scroller.value)
    measure()
  })
  onUpdated(measure)
  onBeforeUnmount(() => observer.disconnect())
  return { fades, measure, onWheel }
}
