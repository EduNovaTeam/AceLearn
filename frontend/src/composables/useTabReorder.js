import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

/** Reveal margin and edge-scroll zone, in CSS pixels. */
export const TAB_EDGE = 24

/** The strip's direct children are the movable rows. A drop never activates the grabbed row.
 * The strip normally scrolls itself; a settings list can share its enclosing pane's viewport. */
export function useTabReorder(scroller, {
  tabs, disabled, horizontal, select, reorder, dragChange, focus, viewport = scroller, reorderOnArrow = false,
}) {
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
    const pane = viewport.value
    const row = horizontal()
    const axis = row ? 'clientX' : 'clientY'
    const scroll = row ? 'scrollLeft' : 'scrollTop'
    if (from.value < 0) {
      if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 5) return
      suppressClick = true
      from.value = to.value = pointer.index
      dragChange?.(true)
      // Measure the unshifted strip once. Animated siblings must never move their own hit thresholds.
      const start = row ? 'left' : 'top'
      const size = row ? 'width' : 'height'
      const origin = pane.getBoundingClientRect()[start] - pane[scroll]
      pointer.slots = Array.from(list.children, tab => {
        const rect = tab.getBoundingClientRect()
        const edge = rect[start] - origin
        return { start: edge, middle: edge + rect[size] / 2, end: edge + rect[size] }
      })
      const slot = pointer.slots[pointer.index]
      pointer.grab = (row ? pointer.x : pointer.y) - origin - slot.start
      pointer.span = slot.end - slot.start + parseFloat(getComputedStyle(list).gap)
      pointer.list = list
      pointer.tab = list.children[pointer.index]
    }
    const rect = pane.getBoundingClientRect()
    pointer.inside = event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom
    pointer.point = event[axis] - (row ? rect.left : rect.top)
    pointer.limit = row ? rect.width : rect.height
    if (pane !== list) {
      // A pane can scroll past the last row into its padding. Keep the edge zone droppable
      // after auto-scroll stops, but a drop over unrelated controls still cancels.
      const coordinate = pointer.point + pane[scroll]
      pointer.inside &&= coordinate >= pointer.slots[0].start - TAB_EDGE && coordinate <= pointer.slots.at(-1).end + TAB_EDGE
    }
    preview()
  }

  function preview() {
    const pane = viewport.value
    const { list, slots, index, inside, point, limit, span, grab } = pointer
    const scroll = horizontal() ? 'scrollLeft' : 'scrollTop'
    const coordinate = point + pane[scroll]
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
        const before = pane[scroll]
        const step = Math.sign(speed) * Math.ceil(Math.abs(speed) / 2)
        // Do not scroll into unrelated settings above or below the list.
        if (pane !== list && (step < 0 ? before <= slots[0].start : before + limit >= slots.at(-1).end)) return
        pane[scroll] = before + step
        if (before !== pane[scroll]) preview()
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
    const { button, id, tab, list } = pointer
    pointer = null
    window.removeEventListener('pointermove', movePointer)
    window.removeEventListener('pointerup', dropPointer)
    window.removeEventListener('pointercancel', cancelPointer)
    window.removeEventListener('keydown', escapeDrag, true)
    window.removeEventListener('blur', finishDrag)
    window.removeEventListener('resize', finishDrag)
    if (button.hasPointerCapture?.(id)) button.releasePointerCapture(id)
    if (from.value < 0) return true
    cancelAnimationFrame(scrollFrame)
    scrollFrame = 0
    from.value = to.value = -1
    list.style.removeProperty('--tab-shift')
    tab.style.removeProperty('--tab-drag')
    dragChange?.(false)
    return true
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
    if (!event.altKey && !reorderOnArrow) {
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
