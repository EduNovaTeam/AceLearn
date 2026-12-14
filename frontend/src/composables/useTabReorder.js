import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

/** Reveal margin and edge-scroll zone, in CSS pixels. */
export const TAB_EDGE = 24

/** The strip's direct children are its tabs. A drop moves a tab; it never activates it. */
export function useTabReorder(scroller, { tabs, disabled, horizontal, select, reorder, dragChange, focus }) {
  const from = ref(-1)
  const to = ref(-1)
  let pointer = null
  let suppressClick = false
  let scrollFrame = 0

  function onSelect(event, item) {
    if (suppressClick && event.detail) return
    select(item)
  }

  function press(event, index) {
    if (event.button !== 0 || event.isPrimary === false || pointer) return
    suppressClick = false
    if (disabled() || tabs().length < 2) return
    const button = event.currentTarget
    pointer = { id: event.pointerId, button, index, x: event.clientX, y: event.clientY }
    button.setPointerCapture?.(event.pointerId)
    window.addEventListener('pointermove', movePointer)
    window.addEventListener('pointerup', dropPointer)
    window.addEventListener('pointercancel', cancelPointer)
    window.addEventListener('keydown', escapeDrag, true)
    window.addEventListener('blur', finishDrag)
    window.addEventListener('resize', finishDrag)
  }

  function escapeDrag(event) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    finishDrag()
  }

  function cancelPointer(event) {
    if (event.pointerId === pointer?.id) finishDrag()
  }

  function movePointer(event) {
    if (!pointer || event.pointerId !== pointer.id) return
    const list = scroller.value
    const row = horizontal()
    const axis = row ? 'clientX' : 'clientY'
    const scroll = row ? 'scrollLeft' : 'scrollTop'
    if (from.value < 0) {
      if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 5) return
      suppressClick = true
      from.value = to.value = pointer.index
      dragChange(true)
      // Measure the unshifted strip once. Animated siblings must never move their own hit thresholds.
      const start = row ? 'left' : 'top'
      const size = row ? 'width' : 'height'
      const origin = list.getBoundingClientRect()[start] - list[scroll]
      pointer.slots = Array.from(list.children, tab => {
        const rect = tab.getBoundingClientRect()
        const edge = rect[start] - origin
        return { start: edge, middle: edge + rect[size] / 2, end: edge + rect[size] }
      })
      const slot = pointer.slots[pointer.index]
      pointer.grab = (row ? pointer.x : pointer.y) - origin - slot.start
      pointer.span = slot.end - slot.start + parseFloat(getComputedStyle(list).gap)
      pointer.tab = list.children[pointer.index]
    }
    const rect = list.getBoundingClientRect()
    pointer.inside = event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom
    pointer.point = event[axis] - (row ? rect.left : rect.top)
    pointer.limit = row ? rect.width : rect.height
    preview()
  }

  function preview() {
    const list = scroller.value
    const { slots, index, inside, point, limit, span, grab } = pointer
    const scroll = horizontal() ? 'scrollLeft' : 'scrollTop'
    const coordinate = point + list[scroll]
    // Count midpoints of the *other* tabs. This is an insertion index after removal in either direction.
    let target = index
    if (inside) {
      while (target < slots.length - 1 && coordinate >= slots[target + 1].middle) target++
      while (target > 0 && coordinate < slots[target - 1].middle) target--
    }
    if (to.value !== target) {
      to.value = target
      list.style.setProperty('--tab-shift', (target > index ? -span : span) + 'px')
    }
    const slot = slots[index]
    const offset = Math.max(slots[0].start - slot.start, Math.min(coordinate - grab - slot.start, slots.at(-1).end - slot.end))
    pointer.tab.style.setProperty('--tab-drag', (inside ? offset : 0) + 'px')
    const edge = Math.min(TAB_EDGE, limit / 3)
    const speed = point < edge ? point - edge : Math.max(0, point - limit + edge)
    if (!inside || !speed) {
      cancelAnimationFrame(scrollFrame)
      scrollFrame = 0
    } else if (!scrollFrame) {
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0
        const before = list[scroll]
        list[scroll] += Math.sign(speed) * Math.ceil(Math.abs(speed) / 2)
        if (before !== list[scroll]) preview()
      })
    }
  }

  function dropPointer(event) {
    if (!pointer || event.pointerId !== pointer.id) return
    if (from.value >= 0) movePointer(event)
    const start = from.value, target = to.value
    finishDrag()
    if (start !== target) reorder(start, target)
  }

  function finishDrag() {
    if (!pointer) return
    const { button, id, tab } = pointer
    pointer = null
    window.removeEventListener('pointermove', movePointer)
    window.removeEventListener('pointerup', dropPointer)
    window.removeEventListener('pointercancel', cancelPointer)
    window.removeEventListener('keydown', escapeDrag, true)
    window.removeEventListener('blur', finishDrag)
    window.removeEventListener('resize', finishDrag)
    if (button.hasPointerCapture?.(id)) button.releasePointerCapture(id)
    if (from.value < 0) return
    cancelAnimationFrame(scrollFrame)
    scrollFrame = 0
    from.value = to.value = -1
    scroller.value.style.removeProperty('--tab-shift')
    tab.style.removeProperty('--tab-drag')
    dragChange(false)
  }

  function onKeyDown(event, index) {
    const items = tabs()
    if (disabled() || pointer || !items[index]) return
    const forward = horizontal() ? 'ArrowRight' : 'ArrowDown'
    const backward = horizontal() ? 'ArrowLeft' : 'ArrowUp'
    if (event.key !== forward && event.key !== backward) return
    event.preventDefault()
    const target = index + (event.key === forward ? 1 : -1)
    if (!items[target]) return
    if (!event.altKey) {
      focus(items[target].id)
      return
    }
    const id = items[index].id
    reorder(index, target)
    void nextTick(() => focus(id))
  }

  watch(horizontal, finishDrag)
  watch(disabled, value => { if (value) finishDrag() })
  onBeforeUnmount(finishDrag)
  return { from, to, press, cancelPointer, finishDrag, onKeyDown, onSelect }
}
