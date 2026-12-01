<!--
  Tab bar at the top of the chat column, on the row of the column's collapse button (a 1px divider
  separates them): one tab per conversation of the session, titled by its first question, then 「+」
  for a new conversation. Browser-style: the tabs stand on the bar's bottom line and the open tab is
  the colour of the conversation below, running down into it without a line between them. Tabs that do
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
      :class="{ 'fade-start': fades.start, 'fade-end': fades.end }"
      role="tablist"
      :aria-label="t('chat.tabsLabel')"
      data-testid="chat-tabs-scroller"
      @scroll.passive="measure"
      @wheel="onWheel"
    >
      <div
        v-for="tab in tabs"
        :key="tab.id"
        class="chat-tab"
        :class="{ active: tab.id === activeId, confirming: confirmingId === tab.id }"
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
          @click="emit('select', tab.id)"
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

const props = defineProps({
  /** [{ id, title, used, generating }]: `used` = the conversation has questions (closing it deletes them). */
  tabs: { type: Array, required: true },
  activeId: { type: String, default: null },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['select', 'create', 'close'])

/** Width of the fade at an edge that has more tabs behind it; also the margin kept around a revealed tab. */
const FADE = 24
const scroller = ref(null)
const fades = reactive({ start: false, end: false })
/** Tab whose close button is waiting for the confirming second click. */
const confirmingId = ref(null)
let observer = null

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
  const left = Math.max(0, tab.offsetLeft - FADE), right = tab.offsetLeft + tab.offsetWidth + FADE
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

watch(() => props.tabs.map(tab => `${tab.id}:${tab.title}`).join('|'), () => {
  measure()
  if (props.activeId) reveal(props.activeId)
}, { flush: 'post' })
watch(() => props.activeId, (id) => { if (id) reveal(id) }, { flush: 'post' })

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
/* Same height as the explanation column's header; the collapse button (10px + 28px) sits in the left gap.
   The bottom line is drawn under the tabs, so the open tab covers it and runs into the conversation. */
.chat-tabs {
  position: relative;
  display: flex;
  flex: 0 0 48px;
  align-items: flex-end;
  gap: 4px;
  height: 48px;
  min-width: 0;
  padding: 0 10px 0 46px;
  background: color-mix(in srgb, var(--nw-text-primary) 5%, var(--nw-bg-base));
}
.chat-tabs::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 1px;
  background: var(--nw-border-soft);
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
  z-index: 1;
  display: flex;
  flex: 0 1 auto;
  align-items: flex-end;
  gap: 0;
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
  height: 36px;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 10px 10px 0 0;
  color: var(--nw-text-secondary);
  transition: background 150ms, color 150ms;
}
/* Thin separators between neighbouring background tabs, as in a browser. */
.chat-tab:not(.active) + .chat-tab:not(.active)::before {
  content: '';
  position: absolute;
  top: 10px;
  bottom: 10px;
  left: -1px;
  width: 1px;
  background: var(--nw-border);
}
.chat-tab:not(.active):hover { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06)); color: var(--nw-text-primary); }
.chat-tab:hover::before,
.chat-tab:hover + .chat-tab::before { opacity: 0; }
.chat-tab.active {
  z-index: 1;
  border-color: var(--nw-border-soft);
  background: var(--nw-bg-base);
  color: var(--nw-text-primary);
}
.chat-tab-main {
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
.chat-tab-main:focus-visible,
.chat-tab-close:focus-visible { outline: 2px solid var(--nw-primary); outline-offset: -2px; }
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
  border-radius: 6px;
  background: transparent;
  color: var(--nw-text-tertiary);
  cursor: pointer;
}
.chat-tab:hover .chat-tab-close,
.chat-tab.active .chat-tab-close,
.chat-tab:focus-within .chat-tab-close,
.chat-tab.confirming .chat-tab-close { opacity: 1; }
.chat-tab-close:hover { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.08)); color: var(--nw-text-primary); }
.chat-tab.confirming .chat-tab-close { color: var(--nw-danger); }
.chat-tab-new {
  flex: 0 0 auto;
  align-self: center;
}
@keyframes chat-tab-pulse { 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) {
  .chat-tab,
  .chat-tab-busy { transition: none; animation: none; }
}
</style>
