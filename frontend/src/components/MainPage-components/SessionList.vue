<!--
  SessionList.vue
  ---------------
  The courseware tabs (one tab per learning session) owned by the sidebar.
  Each tab shows the courseware format icon, its title, the active state and a
  close button; the list scrolls when it overflows (down in `left`, sideways in
  `top`). Clicking a tab emits `select(session)` and the page routes to
  /read/<id>.

  Closing never touches the original file on disk — it deletes the session
  (its explanations and chat). A session without any message closes in one
  click; once it has messages (server `used`), the × turns into a trash can on
  the first click and only the second click deletes it, as in the chat tabs.
  Moving the pointer off the tab or moving focus away cancels that second step.

  Tabs can be reordered by dragging, or with Alt+←/→ (top) / Alt+↑/↓ (left);
  arrows alone move focus. The list's close-confirm and drag states are
  reported to SideBar through `confirm-change` / `drag-change` so it does not
  collapse while one is in progress.
-->
<template>
  <div
    ref="scroller"
    class="session-list"
    :class="[`position-${position}`, { sorting: from >= 0 }]"
    role="tablist"
    :aria-orientation="position === 'top' ? 'horizontal' : 'vertical'"
    :aria-label="t('nav.tabsLabel')"
    :aria-description="t('nav.reorderHint')"
    data-testid="session-tabs"
    @wheel="onWheel"
  >
    <div
      v-for="(session, index) in pendingOrder ?? sessions"
      :key="session.id"
      class="session-tab"
      :class="{
        active: session.id === activeSessionId,
        confirming: confirmId === session.id,
        dragging: index === from,
        displaced: (index > from && index <= to) || (index < from && index >= to),
        disabled,
      }"
      data-testid="session-row"
      :data-session-id="session.id"
      @mouseleave="cancelConfirm(session.id)"
      @focusout="onFocusOut($event, session)"
    >
      <button
        type="button"
        role="tab"
        class="session-tab-main"
        :aria-selected="session.id === activeSessionId"
        :tabindex="tabIndexFor(session, index)"
        :title="titleOf(session)"
        :disabled="disabled"
        @pointerdown="press($event, index)"
        @lostpointercapture="cancelPointer"
        @click="onSelect($event, session)"
        @keydown="onKeyDown($event, index)"
      >
        <span class="session-kind" aria-hidden="true">
          <n-icon :size="15" :component="kindIcon(session.fileType)" />
        </span>
        <span class="session-title">{{ titleOf(session) }}</span>
      </button>
      <button
        type="button"
        class="session-close"
        data-testid="session-close"
        :disabled="disabled"
        :aria-label="confirmId === session.id ? t('nav.confirmCloseSession') : t('nav.closeSession')"
        :title="confirmId === session.id ? t('nav.confirmCloseSession') : t('nav.closeSession')"
        @click.stop="onClose(session)"
        @blur="cancelConfirm(session.id)"
        @keydown.escape="cancelConfirm(session.id)"
      >
        <n-icon :size="14" :component="confirmId === session.id ? TrashOutline : CloseOutline" />
      </button>
    </div>

    <div v-if="!sessions.length" class="empty-hint">{{ emptyHint || t('nav.noSessions') }}</div>
  </div>
</template>

<script setup>
import { t } from '@/i18n/Index.js'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NIcon } from 'naive-ui'
import {
  CloseOutline,
  DocumentOutline,
  DocumentTextOutline,
  EaselOutline,
  LogoMarkdown,
  TrashOutline,
} from '@vicons/ionicons5'

/** A little room around the revealed tab, like the chat tabs keep at an edge. */
const FADE = 24
const KIND_ICONS = {
  pdf: DocumentTextOutline,
  pptx: EaselOutline,
  docx: DocumentOutline,
  md: LogoMarkdown,
}

const props = defineProps({
  /** [{ id, title, fileType, used }] — `used` = the session has messages (closing it deletes them). */
  sessions: { type: Array, default: () => [] },
  activeSessionId: { type: [Number, String, null], default: null },
  disabled: { type: Boolean, default: false },
  emptyHint: { type: String, default: '' },
  /** `left` = vertical list; `top` = horizontal tab strip. */
  position: { type: String, default: 'left', validator: (value) => ['left', 'top'].includes(value) },
})
const emit = defineEmits(['select', 'delete', 'reorder', 'confirm-change', 'drag-change'])

const scroller = ref(null)
/** Tab whose close is waiting for the confirming second click. */
const confirmId = ref(null)
const from = ref(-1)
const to = ref(-1)
// Keep the drop visible while the serialized save is pending. The parent's response is authoritative.
const pendingOrder = shallowRef(null)
const horizontal = computed(() => props.position === 'top')
const hasActive = computed(() => props.sessions.some(session => session.id === props.activeSessionId))

function kindIcon(kind) {
  return KIND_ICONS[kind] ?? DocumentOutline
}
function titleOf(session) {
  return String(session?.title || '') || t('nav.untitledSession')
}
/** Roving tabindex: the open tab, or the first one when nothing is open. */
function tabIndexFor(session, index) {
  return session.id === props.activeSessionId || (!hasActive.value && index === 0) ? 0 : -1
}

// ── close (two steps once the session has messages) ──────────────────────
function setConfirm(id) {
  if (confirmId.value === id) return
  confirmId.value = id
  emit('confirm-change', id !== null)
}
function cancelConfirm(id) {
  if (confirmId.value === id) setConfirm(null)
}
function onFocusOut(event, session) {
  const next = event.relatedTarget
  if (next && event.currentTarget.contains(next)) return
  cancelConfirm(session.id)
}
function onClose(session) {
  if (props.disabled) return
  if (session.used && confirmId.value !== session.id) {
    setConfirm(session.id)
    return
  }
  setConfirm(null)
  emit('delete', session.id)
}

// ── drag reorder ─────────────────────────────────────────────────────────
let pointer = null
let suppressClick = false
let scrollFrame = 0

function onSelect(event, session) {
  if (suppressClick && event.detail) return
  emit('select', session)
}

function press(event, index) {
  if (event.button !== 0 || event.isPrimary === false || pointer) return
  suppressClick = false
  if (props.disabled || props.sessions.length < 2) return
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
  const axis = horizontal.value ? 'clientX' : 'clientY'
  const scroll = horizontal.value ? 'scrollLeft' : 'scrollTop'
  if (from.value < 0) {
    if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 5) return
    suppressClick = true
    setConfirm(null)
    from.value = to.value = pointer.index
    emit('drag-change', true)
    // Measure the unshifted strip once. Animated siblings must never move their own hit thresholds.
    const start = horizontal.value ? 'left' : 'top'
    const size = horizontal.value ? 'width' : 'height'
    const origin = list.getBoundingClientRect()[start] - list[scroll]
    pointer.slots = Array.from(list.children, tab => {
      const rect = tab.getBoundingClientRect()
      const edge = rect[start] - origin
      return { start: edge, middle: edge + rect[size] / 2, end: edge + rect[size] }
    })
    const slot = pointer.slots[pointer.index]
    pointer.grab = (horizontal.value ? pointer.x : pointer.y) - origin - slot.start
    pointer.span = slot.end - slot.start + parseFloat(getComputedStyle(list).gap)
    pointer.tab = list.children[pointer.index]
  }
  const rect = list.getBoundingClientRect()
  pointer.inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom
  pointer.point = event[axis] - (horizontal.value ? rect.left : rect.top)
  pointer.limit = horizontal.value ? rect.width : rect.height
  preview()
}

function preview() {
  const list = scroller.value
  const { slots, index, inside, point, limit, span, grab } = pointer
  const scroll = horizontal.value ? 'scrollLeft' : 'scrollTop'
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
  const edge = Math.min(FADE, limit / 3)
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
  emit('drag-change', false)
}

function reorder(start, target) {
  const ordered = props.sessions.slice()
  const [moved] = ordered.splice(start, 1)
  ordered.splice(target, 0, moved)
  pendingOrder.value = ordered
  emit('reorder', ordered.map(session => session.id))
}

// ── keyboard (arrows move focus, Alt+arrows move the tab) ────────────────
function onKeyDown(event, index) {
  const session = props.sessions[index]
  if (!session || props.disabled || pointer) return
  if (event.key === 'Escape') {
    cancelConfirm(session.id)
    return
  }
  const forward = horizontal.value ? 'ArrowRight' : 'ArrowDown'
  const backward = horizontal.value ? 'ArrowLeft' : 'ArrowUp'
  if (event.key !== forward && event.key !== backward) return
  event.preventDefault()
  const delta = event.key === forward ? 1 : -1
  const target = index + delta
  if (target < 0 || target >= props.sessions.length) return
  if (!event.altKey) {
    focusSession(props.sessions[target].id)
    return
  }
  reorder(index, target)
  void nextTick(() => focusSession(session.id))
}

// ── overflow scrolling ───────────────────────────────────────────────────
/** A vertical wheel scrolls the top bar's tabs sideways while they overflow. */
function onWheel(event) {
  const element = scroller.value
  if (!element || !horizontal.value) return
  if (element.scrollWidth <= element.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
  event.preventDefault()
  element.scrollLeft += event.deltaY
}
function focusSession(id) {
  const element = scroller.value
  const tab = element?.querySelector(`[data-session-id="${id}"] .session-tab-main`)
  tab?.focus({ preventScroll: true })
  if (tab) reveal(tab.closest('.session-tab'))
}
/** Scrolls a tab into view inside the list only (scrollIntoView would also move the page). */
function reveal(tab) {
  const element = scroller.value
  if (!element || !tab) return
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  if (horizontal.value) {
    if (element.scrollWidth <= element.clientWidth) return
    const left = Math.max(0, tab.offsetLeft - FADE)
    const right = tab.offsetLeft + tab.offsetWidth + FADE
    if (left < element.scrollLeft) element.scrollTo({ left, behavior })
    else if (right > element.scrollLeft + element.clientWidth) element.scrollTo({ left: right - element.clientWidth, behavior })
    return
  }
  if (element.scrollHeight <= element.clientHeight) return
  const top = Math.max(0, tab.offsetTop - FADE)
  const bottom = tab.offsetTop + tab.offsetHeight + FADE
  if (top < element.scrollTop) element.scrollTo({ top, behavior })
  else if (bottom > element.scrollTop + element.clientHeight) element.scrollTo({ top: bottom - element.clientHeight, behavior })
}
function revealActive() {
  void nextTick(() => {
    const element = scroller.value
    const tab = element?.querySelector('.session-tab.active')
    if (tab) reveal(tab)
  })
}

// Drop a pending close for a tab that is gone, and keep the active tab visible.
watch(() => props.sessions.map(session => session.id).join('|'), () => {
  finishDrag()
  const dropped = pendingOrder.value
  pendingOrder.value = null
  if (confirmId.value !== null && !props.sessions.some(session => session.id === confirmId.value)) setConfirm(null)
  if (!dropped) revealActive()
})
watch(() => props.position, finishDrag)
watch(() => props.activeSessionId, revealActive)
watch(() => props.disabled, (disabled) => {
  if (disabled) {
    setConfirm(null)
    finishDrag()
  } else {
    pendingOrder.value = null
  }
})

onMounted(revealActive)
onBeforeUnmount(() => {
  if (confirmId.value !== null) emit('confirm-change', false)
  finishDrag()
})

defineExpose({ reveal })
</script>

<style scoped>
.session-list {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.session-list.position-left {
  flex-direction: column;
  gap: 2px;
  padding: 4px 8px;
  overflow-x: hidden;
  overflow-y: auto;
}
.session-list.position-top {
  flex-direction: row;
  align-items: center;
  gap: 2px;
  padding: 0 4px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}
.session-list.position-top::-webkit-scrollbar { display: none; }

.session-tab {
  position: relative;
  --session-close-room: 28px;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  min-width: 0;
  border-radius: 6px;
  color: var(--nw-text-primary, #1F2329);
}
.position-top .session-tab {
  height: 34px;
  max-width: 200px;
  border-radius: 8px;
}
.session-tab:hover { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06)); }
.session-tab.active {
  background: var(--nw-glass-active-bg, rgba(47, 107, 255, 0.12));
  color: var(--nw-primary, #2F6BFF);
}
.session-tab.active:hover {
  background: var(--nw-glass-active-bg-hover, rgba(47, 107, 255, 0.18));
}
.session-tab.disabled { opacity: 0.6; }
.session-tab.disabled:hover { background: transparent; }
.session-tab.confirming { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06)); }
.sorting .session-tab:not(.dragging) { transition: transform 140ms ease-out; }
.sorting .session-tab.dragging {
  z-index: 1;
  background: var(--nw-bg-elevated, #fff);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16);
}
.sorting .session-tab-main { cursor: grabbing; }
.position-left .dragging { transform: translateY(var(--tab-drag)); }
.position-top .dragging { transform: translateX(var(--tab-drag)); }
.position-left .displaced { transform: translateY(var(--tab-shift)); }
.position-top .displaced { transform: translateX(var(--tab-shift)); }

.session-tab-main {
  touch-action: none;
  user-select: none;
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 34px;
  padding: 0 calc(var(--session-close-room) + 4px) 0 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.session-tab.active .session-tab-main { font-weight: 600; }
.session-tab-main:focus-visible,
.session-close:focus-visible {
  outline: 2px solid var(--nw-primary, #2F6BFF);
  outline-offset: -2px;
}
.session-kind {
  display: inline-flex;
  flex: 0 0 auto;
  color: var(--nw-text-tertiary, #8a94a6);
}
.session-tab.active .session-kind { color: var(--nw-primary, #2F6BFF); }
.session-title {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
  /* Paint into the close slot without changing the title's intrinsic contribution to tab width. */
  padding-inline-end: var(--session-close-room);
  margin-inline-end: calc(-1 * var(--session-close-room));
  mask-image: linear-gradient(to right,
    #000 calc(100% - var(--session-title-cutoff, 0px) - 16px),
    transparent calc(100% - var(--session-title-cutoff, 0px)));
}
.session-list:not(.sorting) .session-tab:is(:hover, :has(:focus-visible), .confirming) .session-title {
  --session-title-cutoff: var(--session-close-room);
}

/* The close button overlays the right edge; only the painted title mask changes on reveal. */
.session-close {
  position: absolute;
  z-index: 1;
  top: 50%;
  right: 6px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06));
  color: var(--nw-text-primary, #1F2329);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
}
.session-list:not(.sorting) .session-tab:is(:hover, :has(:focus-visible), .confirming) .session-close {
  opacity: 1;
  pointer-events: auto;
}
.session-close:hover { background: var(--nw-glass-hover-bg-strong, rgba(15, 23, 42, 0.12)); }
.session-tab.confirming .session-close { color: var(--nw-danger, #D03050); }

.empty-hint {
  flex: 0 0 auto;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--nw-text-tertiary, #8a94a6);
}
@media (prefers-reduced-motion: reduce) {
  .sorting .session-tab:not(.dragging) { transition: none; }
}
</style>
