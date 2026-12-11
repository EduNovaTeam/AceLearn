<!--
  SideBar.vue
  -----------
  Courseware tabs and the session chrome, in two layouts:

    left — a 240px column: brand, new session, search, the vertical
           courseware tabs, then the auto-hide switch and settings at the bottom.
    top  — a 52px bar: logo, new session and search at the left, horizontal
           courseware tabs, then settings at the far right. Auto-hide is configured in Settings.

  `pinned` is the auto-hide switch: `false` moves the whole sidebar out of the
  layout (the page slot is then 0 wide/0 high and the parent owns the edge
  hotzone and the keyboard shortcut). Hovering, focusing, dragging a tab or
  confirming a close keeps it open; hover expansion is an overlay
  (`floating`) so it never squeezes the content. When closed the sidebar is
  `inert`, so nothing inside it can be reached with Tab.

  The parent owns `pinned` and `hovered`; this component reports what it wants
  through `update:pinned` (the auto-hide button) and `update:hovered` (pointer
  enter/leave with a short delay, focus entering/leaving, drag and confirm).
-->
<template>
  <aside
    ref="root"
    class="sidebar glass-surface"
    data-testid="app-sidebar"
    :data-position="position"
    :class="[position, { pinned, floating: !pinned, expanded, hidden: !expanded }]"
    :aria-label="t('nav.sidebarAria')"
    :aria-hidden="expanded ? undefined : 'true'"
    :inert="expanded ? undefined : true"
    @mouseenter="onEnter"
    @mouseleave="onLeave"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
  >
    <!-- The compact top bar keeps the logo, without the brand name. -->
    <div class="brand-row">
      <span class="brand">
        <img class="brand-logo" src="/logo.svg" :alt="t('common.appName')" />
        <span v-if="position === 'left'" class="brand-name">{{ t('common.appName') }}</span>
      </span>
    </div>

    <div class="primary-actions">
      <button
        class="action"
        type="button"
        data-testid="sidebar-new-chat"
        :aria-label="t('nav.newSession')"
        :title="t('nav.newSession')"
        :aria-disabled="disabled ? 'true' : undefined"
        @click="onNewChat"
      >
        <span class="icon-slot"><n-icon :size="20" :component="AddOutline" /></span>
        <span class="action-label">{{ t('nav.newSession') }}</span>
      </button>
      <button
        class="action"
        type="button"
        data-testid="sidebar-search"
        :aria-label="t('nav.search')"
        :title="t('nav.search')"
        @click="emit('search-chat')"
      >
        <span class="icon-slot"><n-icon :size="20" :component="SearchOutline" /></span>
        <span class="action-label">{{ t('nav.search') }}</span>
      </button>
    </div>

    <div class="divider" role="separator" />

    <div class="sessions">
      <SessionList
        :sessions="sessions"
        :active-session-id="activeSessionId"
        :disabled="disabled"
        :position="position"
        :empty-hint="t('nav.noSessions')"
        @select="(session) => emit('select-session', session)"
        @delete="(id) => emit('delete-session', id)"
        @reorder="(ids) => emit('reorder', ids)"
        @confirm-change="onConfirmChange"
        @drag-change="onDragChange"
      />
    </div>

    <div class="trailing">
      <button
        v-if="position === 'left'"
        class="icon-btn auto-hide-btn"
        type="button"
        data-testid="sidebar-autohide"
        :aria-label="pinActionLabel"
        :title="pinActionLabel"
        @click="onTogglePinned"
      >
        <n-icon :size="18" :component="pinned ? EyeOffOutline : PinOutline" />
      </button>
      <button
        class="action settings-action"
        type="button"
        data-testid="sidebar-settings"
        :aria-label="t('nav.settings')"
        :title="t('nav.settings')"
        @click="emit('open-settings')"
      >
        <span class="icon-slot"><n-icon :size="20" :component="SettingsOutline" /></span>
        <span class="action-label">{{ t('nav.settings') }}</span>
      </button>
    </div>
  </aside>
</template>

<script setup>
import { t } from '@/i18n/Index.js'
import { computed, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import { NIcon } from 'naive-ui'
import {
  AddOutline,
  SearchOutline,
  SettingsOutline,
  EyeOffOutline,
  PinOutline,
} from '@vicons/ionicons5'
import SessionList from './SessionList.vue'

/** Delay before a pointer/focus that left the sidebar actually closes it. */
const HIDE_DELAY = 180

const props = defineProps({
  /** Auto-hide switch: `false` = the sidebar is out of the layout. */
  pinned: { type: Boolean, default: false },
  /** Pointer is on the edge hotzone or the sidebar (the parent owns the hotzone). */
  hovered: { type: Boolean, default: false },
  sessions: { type: Array, default: () => [] },
  activeSessionId: { type: [Number, String, null], default: null },
  disabled: { type: Boolean, default: false },
  /** `left` = 240px column; `top` = one 52px bar. */
  position: { type: String, default: 'left', validator: (value) => ['left', 'top'].includes(value) },
})
const emit = defineEmits([
  'update:pinned', 'update:hovered', 'new-chat', 'search-chat', 'open-settings', 'select-session', 'delete-session', 'reorder',
])

const pointerInside = ref(false)
const focusInside = ref(false)
const dragging = ref(false)
const confirming = ref(false)
const root = ref(null)
let hideTimer = null

/** Focus, a drag in progress or a pending close keep the sidebar open even when the pointer leaves. */
const held = computed(() => focusInside.value || dragging.value || confirming.value)
const expanded = computed(() => props.pinned || props.hovered || held.value)
const pinActionLabel = computed(() => (props.pinned ? t('nav.autoHideSidebar') : t('nav.pinSidebar')))

function clearHide() {
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

/** Ask the parent to close the sidebar, but only once nothing holds it open. */
function requestHide() {
  if (props.pinned) return
  clearHide()
  if (pointerInside.value || held.value) return
  hideTimer = setTimeout(() => {
    hideTimer = null
    if (props.pinned || pointerInside.value || held.value) return
    emit('update:hovered', false)
  }, HIDE_DELAY)
}

function reveal() {
  clearHide()
  if (!props.pinned && !props.hovered) emit('update:hovered', true)
}

/**
 * The edge hotzone that opens the overlay belongs to the parent. When the
 * overlay appears under a pointer that is still on that hotzone, leaving for
 * the content may not produce a mouseleave on the sidebar at all, so track the
 * pointer against the overlay's own box instead (the hotzone lies inside it).
 */
function onWindowPointerMove(event) {
  const element = root.value
  if (!element) return
  // The pointer is still in the stationary hotzone while the panel is sliding into place.
  if (event.target instanceof Element && event.target.closest('.navigation-edge')) {
    pointerInside.value = true
    clearHide()
    return
  }
  const rect = element.getBoundingClientRect()
  const inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom
  if (inside) {
    pointerInside.value = true
    clearHide()
  } else {
    pointerInside.value = false
    const focused = document.activeElement
    if (focusInside.value && element.contains(focused) && !focused.matches(':focus-visible')) focused.blur()
    requestHide()
  }
}
watchEffect((onCleanup) => {
  if (typeof window === 'undefined' || props.pinned || !expanded.value) return
  window.addEventListener('pointermove', onWindowPointerMove, { passive: true })
  onCleanup(() => window.removeEventListener('pointermove', onWindowPointerMove))
})

function onEnter() {
  pointerInside.value = true
  reveal()
}
function onLeave() {
  pointerInside.value = false
  requestHide()
}
function onFocusIn() {
  focusInside.value = true
  reveal()
}
function onFocusOut(event) {
  const next = event.relatedTarget
  if (next && event.currentTarget.contains(next)) return
  focusInside.value = false
  requestHide()
}
function onConfirmChange(open) {
  confirming.value = open
  if (open) reveal()
  else requestHide()
}
function onDragChange(draggingNow) {
  dragging.value = draggingNow
  if (draggingNow) reveal()
  else requestHide()
}
function onTogglePinned() {
  clearHide()
  emit('update:pinned', !props.pinned)
  emit('update:hovered', false)
}
function onNewChat() {
  if (props.disabled) return
  emit('new-chat')
}

// Pinning keeps it open; unpinning (or a hover set elsewhere) re-evaluates the delay.
watch(() => props.pinned, (pinned) => {
  if (pinned) clearHide()
  else requestHide()
})
watch(() => props.hovered, (hovered) => {
  if (hovered) clearHide()
  else requestHide()
})

onBeforeUnmount(() => {
  clearHide()
})
</script>

<style scoped>
.sidebar {
  display: flex;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--nw-bg-base, #FFFFFF);
  color: var(--nw-text-primary, #1F2329);
  transition: transform 200ms ease, opacity 160ms ease;
}
.sidebar.left {
  flex-direction: column;
  width: 240px;
  flex: 0 0 240px;
  height: 100%;
  border-right: 1px solid var(--nw-border, #E5E7EB);
}
.sidebar.top {
  flex-direction: row;
  align-items: center;
  gap: 4px;
  width: 100%;
  height: 52px;
  padding: 0 8px;
  border-bottom: 1px solid var(--nw-border, #E5E7EB);
}

/* Out of the layout (the slot is 0 wide/0 high): the sidebar only ever shows
   as an overlay, so it must not keep a rail of its own. */
.sidebar.floating {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 50;
  background: var(--nw-glass-bg, rgba(255, 255, 255, 0.62));
  -webkit-backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
}
.sidebar.left.floating {
  width: 240px;
  height: 100%;
  box-shadow: 4px 0 16px rgba(0, 0, 0, 0.08);
  border-right-color: var(--nw-glass-border, rgba(255, 255, 255, 0.72));
}
.sidebar.top.floating {
  width: 100vw;
  height: 52px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08);
  border-bottom-color: var(--nw-glass-border, rgba(255, 255, 255, 0.72));
}
.sidebar.left.hidden { transform: translateX(-100%); opacity: 0; pointer-events: none; }
.sidebar.top.hidden { transform: translateY(-100%); opacity: 0; pointer-events: none; }

@media (prefers-reduced-motion: reduce) {
  .sidebar { transition: none; }
}

/* ── brand (left layout) ──────────────────────────────────────────────── */
.brand-row {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  height: 56px;
  padding: 0 12px;
}
.brand {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.brand-logo {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  object-fit: contain;
  display: block;
}
.brand-name {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 15px;
  font-weight: 600;
}
.icon-btn {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--nw-text-secondary, #5A6470);
  cursor: pointer;
}
.icon-btn:hover { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06)); color: var(--nw-text-primary, #1F2329); }
.icon-btn:focus-visible,
.action:focus-visible,
.sidebar :deep(.session-tab-main:focus-visible),
.sidebar :deep(.session-close:focus-visible) {
  outline: 2px solid var(--nw-primary, #2F6BFF);
  outline-offset: -2px;
}

/* ── new session + search ─────────────────────────────────────────────── */
.primary-actions {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 2px;
  padding: 2px 8px;
}
.action {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}
.action:hover { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06)); }
.action[aria-disabled='true'] { cursor: not-allowed; opacity: 0.6; }
.action[aria-disabled='true']:hover { background: transparent; }
.icon-slot {
  display: inline-flex;
  flex: 0 0 24px;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
}
.action-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.divider {
  flex: 0 0 1px;
  margin: 6px 12px;
  background: var(--nw-border, #E5E7EB);
}

/* ── courseware tabs ──────────────────────────────────────────────────── */
.sessions {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
.sidebar.top .sessions { overflow: hidden; }

/* ── switch + settings (the end of the sidebar) ───────────────────────── */
.trailing {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-top: 1px solid var(--nw-border, #E5E7EB);
}
.settings-action { flex: 1 1 auto; }

/* ── top layout: one compact bar ──────────────────────────────────────── */
.sidebar.top .brand-row { height: 52px; padding: 0 4px; }
.sidebar.top .primary-actions { flex-direction: row; gap: 0; padding: 0; }
.sidebar.top .divider { width: 1px; height: 20px; margin: 0 6px; }
.sidebar.top .trailing { flex-direction: row; padding: 0; border-top: none; }
.sidebar.top .action {
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border-radius: 8px;
}
.sidebar.top .action-label { display: none; }
.sidebar.top .icon-slot { flex: 0 0 auto; }
</style>
