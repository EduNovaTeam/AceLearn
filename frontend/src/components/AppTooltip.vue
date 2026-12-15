<template>
  <n-tooltip
    v-if="tip"
    trigger="manual"
    show
    :x="tip.x"
    :y="tip.y"
    :placement="tip.placement"
    :animated="false"
    :show-arrow="false"
    class="app-tooltip"
    :class="{ scrollable }"
    role="tooltip"
    @pointerenter="keep"
    @pointerleave="hide"
  >
    <div class="tooltip-line">
      <span ref="content">{{ tip.text }}</span>
      <kbd v-if="bindings.labels[tip.action]" class="shortcut-key">{{ bindings.labels[tip.action] }}</kbd>
    </div>
    <div v-if="tip.note" class="tooltip-note">{{ tip.note }}</div>
  </n-tooltip>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NTooltip } from 'naive-ui'
import { bindings } from '@/composables/useShortcuts.js'

// One tooltip per window, not a popover instance for every page, message and tab. An empty
// data-tooltip reuses the control's accessible name; longer descriptions are always plain text.
const tip = shallowRef(null)
const content = ref(null)
const scrollable = ref(false)
// Short hints must never steal a click from the next control. Only genuine overflow needs a hit area.
watch([content, tip], () => {
  const bubble = content.value?.closest('.app-tooltip')
  scrollable.value = !!bubble && bubble.scrollHeight > bubble.clientHeight
}, { flush: 'post' })
let anchor = null
let timer
const listeners = new AbortController()
const changes = new MutationObserver(render)
const size = new ResizeObserver(() => {
  if (!anchor?.getClientRects().length) hide()
})

function keep() { clearTimeout(timer) }
function hide() {
  keep()
  changes.disconnect()
  size.disconnect()
  anchor = null
  tip.value = null
}
function render() {
  const text = anchor?.dataset.tooltip || anchor?.getAttribute('aria-label')
  if (!text || !anchor.isConnected || anchor.getAttribute('aria-expanded') === 'true'
    || !anchor.matches(':hover, :focus-visible, :has(:focus-visible)')) return hide()
  const rect = anchor.getBoundingClientRect()
  const above = rect.top > window.innerHeight - rect.bottom
  const vertical = rect.height > window.innerHeight / 2 || anchor.closest('.sidebar.left')
  tip.value = {
    text, note: anchor.dataset.tooltipNote, action: anchor.dataset.shortcut,
    x: vertical ? rect.right : rect.left + rect.width / 2,
    y: vertical ? rect.top + rect.height / 2 : above ? rect.top : rect.bottom,
    placement: vertical ? 'right' : above ? 'top' : 'bottom',
  }
}
function enter(event) {
  if (event.buttons || event.pointerType === 'touch') return
  const target = event.target.closest?.('[data-tooltip]')
  if (!target || (event.type === 'focusin' && !event.target.matches(':focus-visible'))) return
  if (target === anchor) {
    if (tip.value) keep()
    return
  }
  hide()
  anchor = target
  timer = setTimeout(() => {
    render()
    if (!anchor) return
    changes.observe(anchor, { attributes: true, attributeFilter: ['aria-label', 'data-tooltip', 'data-tooltip-note', 'data-shortcut'] })
    size.observe(anchor)
  }, 400)
}
function leave(event) {
  if (!anchor?.contains(event.target) || anchor.contains(event.relatedTarget)) return
  // Allow the pointer to cross the gap to scroll a long quote.
  if (!scrollable.value || event.type === 'focusout') return hide()
  keep()
  timer = setTimeout(hide, 140)
}
function dismiss(event) {
  if (!anchor || (event.type === 'scroll' && !event.target.contains(anchor))) return
  if (!event.target.closest?.('.app-tooltip')) hide()
}
onMounted(() => {
  const options = { capture: true, signal: listeners.signal }
  for (const name of ['pointerover', 'focusin', 'click']) document.addEventListener(name, enter, options)
  for (const name of ['pointerout', 'focusout']) document.addEventListener(name, leave, options)
  for (const name of ['pointerdown', 'keydown', 'scroll']) document.addEventListener(name, dismiss, options)
  window.addEventListener('blur', hide, { signal: listeners.signal })
  window.addEventListener('resize', hide, { signal: listeners.signal })
})
onBeforeUnmount(() => {
  listeners.abort()
  hide()
})
</script>

<style scoped>
.tooltip-line { display: flex; align-items: center; gap: 12px; }
.tooltip-line > span { min-width: 0; }
.tooltip-note { color: var(--nw-text-secondary); font-size: calc(12px * var(--nw-ui-scale, 1)); }
</style>
