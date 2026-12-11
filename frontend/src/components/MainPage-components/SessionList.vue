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
    :class="`position-${position}`"
    role="tablist"
    :aria-orientation="position === 'top' ? 'horizontal' : 'vertical'"
    :aria-label="t('nav.tabsLabel')"
    :aria-description="t('nav.reorderHint')"
    data-testid="session-tabs"
    @wheel="onWheel"
  >
    <div
      v-for="(session, index) in sessions"
      :key="session.id"
      class="session-tab"
      :class="{
        active: session.id === activeSessionId,
        confirming: confirmId === session.id,
        dragging: dragId === session.id,
        'drag-over': dragOverId === session.id,
        disabled,
      }"
      data-testid="session-row"
      :data-session-id="session.id"
      :draggable="!disabled && sessions.length > 1 ? 'true' : 'false'"
      @dragstart="onDragStart($event, session)"
      @dragover="onDragOver($event, session)"
      @drop="onDrop($event, session)"
      @dragend="onDragEnd"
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
        @click="emit('select', session)"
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
const dragId = ref(null)
const dragOverId = ref(null)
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
function onDragStart(event, session) {
  if (props.disabled || props.sessions.length < 2) {
    event.preventDefault()
    return
  }
  dragId.value = session.id
  emit('drag-change', true)
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(session.id))
  }
}
function onDragOver(event, session) {
  if (!dragId.value || dragId.value === session.id) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverId.value = session.id
}
function onDrop(event, session) {
  event.preventDefault()
  const from = props.sessions.findIndex(item => item.id === dragId.value)
  const to = props.sessions.findIndex(item => item.id === session.id)
  finishDrag()
  if (from < 0 || to < 0 || from === to) return
  const ids = props.sessions.map(item => item.id)
  const [moved] = ids.splice(from, 1)
  ids.splice(to, 0, moved)
  emit('reorder', ids)
  focusSession(moved)
}
function onDragEnd() {
  finishDrag()
}
function finishDrag() {
  if (dragId.value === null && dragOverId.value === null) return
  dragId.value = null
  dragOverId.value = null
  emit('drag-change', false)
}

// ── keyboard (arrows move focus, Alt+arrows move the tab) ────────────────
function onKeyDown(event, index) {
  const session = props.sessions[index]
  if (!session || props.disabled) return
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
  const ids = props.sessions.map(item => item.id)
  const [moved] = ids.splice(index, 1)
  ids.splice(target, 0, moved)
  emit('reorder', ids)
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
  if (confirmId.value !== null && !props.sessions.some(session => session.id === confirmId.value)) setConfirm(null)
  revealActive()
})
watch(() => props.activeSessionId, revealActive)
watch(() => props.disabled, (disabled) => {
  if (disabled) {
    setConfirm(null)
    finishDrag()
  }
})

onMounted(revealActive)
onBeforeUnmount(() => {
  if (confirmId.value !== null) emit('confirm-change', false)
  if (dragId.value !== null || dragOverId.value !== null) emit('drag-change', false)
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
.session-tab.dragging { opacity: 0.45; }
.session-tab.confirming { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06)); }

/* Drop indicator: a line above the target in the vertical list, at its left in the top bar. */
.position-left .session-tab.drag-over::before,
.position-top .session-tab.drag-over::before {
  content: '';
  position: absolute;
  background: var(--nw-primary, #2F6BFF);
  border-radius: 1px;
}
.session-tab { position: relative; }
.position-left .session-tab.drag-over::before { top: -1px; right: 4px; left: 4px; height: 2px; }
.position-top .session-tab.drag-over::before { top: 4px; bottom: 4px; left: -1px; width: 2px; }

.session-tab-main {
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
.session-tab:is(:hover, :has(:focus-visible), .confirming) .session-title {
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
.session-tab:is(:hover, :has(:focus-visible), .confirming) .session-close {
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
  .session-tab { transition: none; }
}
</style>
