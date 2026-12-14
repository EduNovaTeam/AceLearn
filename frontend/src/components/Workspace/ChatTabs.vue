<!--
  Tab bar at the top of the chat column, on the row of the column's collapse button (a 1px divider
  separates them): one tab per conversation of the session, titled by its first question, then 「+」
  for a new conversation. Each tab has a separate face, centred in the header. Tabs that do
  not fit scroll sideways (wheel or trackpad) and fade out on the side that has more; 「+」 sits right
  after the last tab and stays pinned at the right edge once the tabs overflow. Closing a tab that has
  questions takes a second click (its questions are deleted); the last tab cannot be closed. A dot
  marks tabs whose answer is still being generated.
-->
<template>
  <div class="chat-tabs" data-testid="chat-tabs">
    <span class="chat-tabs-divider" aria-hidden="true" />
    <div
      ref="scroller"
      class="chat-tabs-scroller"
      :class="{ sorting: from >= 0, 'fade-start': fades.start, 'fade-end': fades.end }"
      role="tablist"
      :aria-label="t('chat.tabsLabel')"
      :aria-description="t('nav.reorderHint')"
      data-testid="chat-tabs-scroller"
      @scroll.passive="measure"
      @wheel="onWheel"
    >
      <div
        v-for="(tab, index) in tabs"
        :key="tab.id"
        class="chat-tab nw-tab"
        :class="{
          active: tab.id === activeId, disabled, confirming: confirmingId === tab.id,
          dragging: index === from,
          displaced: (index > from && index <= to) || (index < from && index >= to),
        }"
        data-testid="chat-tab"
        :data-conversation-id="tab.id"
        @mouseleave="cancelClose(tab.id)"
      >
        <button
          type="button"
          role="tab"
          class="chat-tab-main"
          :aria-selected="tab.id === activeId"
          :title="tab.title"
          :disabled="disabled"
          @pointerdown="press($event, index)"
          @lostpointercapture="cancelPointer"
          @keydown="onKeyDown($event, index)"
          @click="onSelect($event, tab.id)"
        >
          <span
            v-if="tab.generating"
            class="chat-tab-busy"
            data-testid="chat-tab-busy"
            role="status"
            :aria-label="t('chat.generatingLabel')"
          />
          <span class="chat-tab-title">{{ tab.title }}</span>
        </button>
        <button
          v-if="tabs.length > 1"
          type="button"
          class="chat-tab-close"
          data-testid="chat-tab-close"
          :disabled="disabled"
          :aria-label="confirmingId === tab.id ? t('chat.confirmCloseConversation') : t('chat.closeConversation')"
          :title="confirmingId === tab.id ? t('chat.confirmCloseConversation') : t('chat.closeConversation')"
          @click="requestClose(tab)"
          @blur="cancelClose(tab.id)"
        >
          <n-icon :size="13" :component="confirmingId === tab.id ? TrashOutline : CloseOutline" />
        </button>
      </div>
    </div>
    <n-button
      quaternary
      circle
      size="small"
      class="chat-tab-new"
      data-testid="chat-tab-new"
      :disabled="disabled"
      :aria-label="t('chat.newConversation')"
      :title="t('chat.newConversation')"
      @click="emit('create')"
    >
      <template #icon><n-icon :size="16" :component="AddOutline" /></template>
    </n-button>
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { AddOutline, CloseOutline, TrashOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { TAB_EDGE, useTabReorder } from '@/composables/useTabReorder.js'

const props = defineProps({
  /** [{ id, title, used, generating }]: `used` = the conversation has questions (closing it deletes them). */
  tabs: { type: Array, required: true },
  activeId: { type: String, default: null },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['select', 'create', 'close', 'reorder'])

const scroller = ref(null)
const fades = reactive({ start: false, end: false })
/** Tab whose close button is waiting for the confirming second click. */
const confirmingId = ref(null)
let observer = null

const { from, to, press, cancelPointer, finishDrag, onSelect, onKeyDown } = useTabReorder(scroller, {
  tabs: () => props.tabs,
  disabled: () => props.disabled,
  horizontal: () => true,
  select: id => emit('select', id),
  dragChange(dragging) {
    if (dragging) confirmingId.value = null
  },
  reorder(start, target) {
    const ids = props.tabs.map(tab => tab.id)
    const [moved] = ids.splice(start, 1)
    ids.splice(target, 0, moved)
    emit('reorder', ids)
  },
  focus(id) {
    scroller.value?.querySelector(`[data-conversation-id="${id}"] .chat-tab-main`)?.focus({ preventScroll: true })
    reveal(id)
  },
})

function measure() {
  const element = scroller.value
  if (!element) return
  fades.start = element.scrollLeft > 1
  fades.end = element.scrollLeft + element.clientWidth < element.scrollWidth - 1
}

/** A vertical wheel scrolls the tabs sideways while they overflow. */
function onWheel(event) {
  const element = scroller.value
  if (!element || element.scrollWidth <= element.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
  event.preventDefault()
  element.scrollLeft += event.deltaY
}

/** Scrolls the open tab into view inside the bar only (scrollIntoView would also move the clipped column). */
function reveal(id) {
  const element = scroller.value
  const tab = element?.querySelector(`[data-conversation-id="${id}"]`)
  if (!tab || element.scrollWidth <= element.clientWidth) return
  const left = Math.max(0, tab.offsetLeft - TAB_EDGE), right = tab.offsetLeft + tab.offsetWidth + TAB_EDGE
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  if (left < element.scrollLeft) element.scrollTo({ left, behavior })
  else if (right > element.scrollLeft + element.clientWidth) element.scrollTo({ left: right - element.clientWidth, behavior })
}

function requestClose(tab) {
  if (tab.used && confirmingId.value !== tab.id) {
    confirmingId.value = tab.id
    return
  }
  confirmingId.value = null
  emit('close', tab.id)
}

function cancelClose(id) {
  if (confirmingId.value === id) confirmingId.value = null
}

// Reordering an inactive tab must not scroll the strip back to the open tab.
watch(() => props.tabs.map(tab => `${tab.id}:${tab.title}:${tab.generating}`).join('|'), () => {
  finishDrag()
  measure()
}, { flush: 'post' })
watch([() => props.activeId, () => props.tabs.find(tab => tab.id === props.activeId)?.title], ([id]) => {
  if (id) reveal(id)
}, { flush: 'post' })

onMounted(() => {
  observer = new ResizeObserver(measure)
  observer.observe(scroller.value)
  void nextTick(() => {
    measure()
    if (props.activeId) reveal(props.activeId)
  })
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<style scoped>
/* Centre tabs on the collapse button's row, with clear space above and below. */
.chat-tabs {
  display: flex;
  flex: 0 0 48px;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 0 10px 0 46px;
  border-bottom: 1px solid var(--nw-border-soft);
}
.chat-tabs-divider {
  flex: 0 0 auto;
  align-self: center;
  width: 1px;
  height: 20px;
  margin-right: 4px;
  background: var(--nw-border);
}
/* Shrinks to its tabs, so 「+」 follows the last tab; once the tabs overflow it scrolls and 「+」 stays at the edge. */
.chat-tabs-scroller {
  --fade-start: 0px;
  --fade-end: 0px;
  position: relative;
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 4px;
  padding: 6px 4px;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  mask-image: linear-gradient(to right, transparent 0, #000 var(--fade-start), #000 calc(100% - var(--fade-end)), transparent 100%);
}
.chat-tabs-scroller::-webkit-scrollbar { display: none; }
.chat-tabs-scroller.fade-start { --fade-start: 24px; }
.chat-tabs-scroller.fade-end { --fade-end: 24px; }
.chat-tab {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  max-width: 168px;
  height: 34px;
}
.chat-tab:not(.active):not(:hover) { color: var(--nw-text-secondary); }
.sorting .chat-tab:not(.dragging) { transition: transform 140ms ease-out; }
.sorting .chat-tab.dragging { z-index: 1; transform: translateX(var(--tab-drag)); }
.sorting .chat-tab.displaced { transform: translateX(var(--tab-shift)); }
.sorting .chat-tab-main { cursor: grabbing; }
.chat-tabs-scroller.sorting .chat-tab .chat-tab-close { opacity: 0; pointer-events: none; }
.chat-tab-main {
  touch-action: none;
  user-select: none;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 100%;
  padding: 0 10px;
  border: none;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.chat-tab.active .chat-tab-main { font-weight: 600; }
.chat-tab-title {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.chat-tab-busy {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--nw-primary);
  animation: chat-tab-pulse 1.2s ease-in-out infinite;
}
/* The close button keeps its room (hovering never shifts the tabs) and shows on the hovered, open, focused or confirming tab. */
.chat-tab-close {
  display: inline-flex;
  opacity: 0;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin: 0 5px 0 -4px;
  padding: 0;
  border: none;
  border-radius: var(--nw-radius);
  background: transparent;
  color: var(--nw-text-secondary);
  cursor: pointer;
}
.chat-tab:hover .chat-tab-close,
.chat-tab.active .chat-tab-close,
.chat-tab:focus-within .chat-tab-close,
.chat-tab.confirming .chat-tab-close { opacity: 1; }
.chat-tab-close:hover { background: var(--nw-bg-hover); color: var(--nw-text-primary); }
.chat-tab.confirming .chat-tab-close { color: var(--nw-danger); }
.chat-tab-new {
  flex: 0 0 auto;
  align-self: center;
}
@keyframes chat-tab-pulse { 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) {
  .chat-tab-busy { transition: none; animation: none; }
  .sorting .chat-tab:not(.dragging) { transition: none; }
}
</style>
