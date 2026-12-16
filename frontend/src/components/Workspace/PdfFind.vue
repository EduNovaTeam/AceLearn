<template>
  <n-button
    text size="small" class="pdf-find-toggle" data-testid="pdf-find-toggle" data-shortcut="pdfFind"
    data-tooltip :aria-label="t('pdfFind.open')" :aria-expanded="shown" @click="shown ? close() : open()"
  >
    <template #icon><n-icon :component="SearchOutline" /></template>
  </n-button>
  <div v-if="shown" class="pdf-find-bar" role="search" :aria-label="t('pdfFind.open')" data-testid="pdf-find-bar">
    <n-input
      ref="input" v-model:value="query" size="small" class="pdf-find-input" data-testid="pdf-find-input"
      :placeholder="t('pdfFind.input')" :input-props="{ 'aria-label': t('pdfFind.input'), spellcheck: false }"
      @keydown="onInputKey"
    />
    <span role="status" class="pdf-find-count" data-testid="pdf-find-count">
      <n-spin v-if="busy" :size="14" :aria-label="t('pdfFind.searching')" />
      <template v-else-if="total">{{ t('pdfFind.count', { current: ordinal, total }) }}</template>
      <template v-else-if="query.trim() && !failed">{{ t(hasText ? 'pdfFind.none' : 'pdfFind.noText') }}</template>
      <span v-if="failed" data-tooltip :aria-label="t('pdfFind.failed')" role="img"><n-icon :component="AlertCircleOutline" /></span>
    </span>
    <n-button text size="small" data-testid="pdf-find-previous" :disabled="!total" data-tooltip
      :aria-label="t('pdfFind.previous')" @mousedown.prevent @click="step(-1)">
      <template #icon><n-icon :component="ChevronUpOutline" /></template>
    </n-button>
    <n-button text size="small" data-testid="pdf-find-next" :disabled="!total" data-tooltip
      :aria-label="t('pdfFind.next')" @mousedown.prevent @click="step(1)">
      <template #icon><n-icon :component="ChevronDownOutline" /></template>
    </n-button>
    <n-button text size="small" data-testid="pdf-find-close" data-tooltip :aria-label="t('pdfFind.close')" @click="close">
      <template #icon><n-icon :component="CloseOutline" /></template>
    </n-button>
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NIcon, NInput, NSpin } from 'naive-ui'
import { AlertCircleOutline, ChevronDownOutline, ChevronUpOutline, CloseOutline, SearchOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { paintHighlight } from '@/lib/learning/quotes.js'
import { createPdfSearch, pdfMatchRanges } from '@/lib/pdf/find.js'

const props = defineProps({
  pdf: { type: Object, required: true },
  host: { type: Object, required: true },
  current: { type: Number, required: true },
  revealPage: { type: Function, required: true },
})
const shown = ref(false), input = ref(null), query = ref('')
const busy = ref(false), hasText = ref(false), failed = ref(false)
const total = ref(0), ordinal = ref(0)
const ALL = 'acelearn-find', CURRENT = 'acelearn-find-current'
const layers = new Map(), groups = new Map(), order = []
let search = createPdfSearch(props.pdf)
let timer, controller, active, pendingScroll, jumping, highlights
let earlier = 0

async function open() {
  shown.value = true
  window.addEventListener('keydown', onEscape)
  await nextTick()
  input.value?.focus()
  input.value?.select()
}
function close() {
  window.removeEventListener('keydown', onEscape)
  shown.value = false
  query.value = ''
}
function onEscape(event) {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
  if (document.querySelector('[aria-modal="true"], .region-shot, .page-menu-trigger.open, .n-base-selection--active')) return
  event.preventDefault()
  close()
}
function onInputKey(event) {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return
  event.preventDefault()
  if (timer) void run()
  else if (active) step(event.shiftKey ? -1 : 1)
}

// Watch text-layer replacement only while searching. A page can render after the jump,
// re-render on zoom, or drop all its text while offscreen. Never touch the user's selection.
const observer = new MutationObserver(records => {
  const changed = new Set()
  for (const record of records) {
    const layer = record.target.closest('.pdf-text-layer, .xfaLayer')
    if (layer) changed.add(layer)
  }
  for (const layer of changed) updateLayer(layer)
})
function updateLayer(layer) {
  const page = Number(layer.dataset.quotePage)
  if (layer.hasChildNodes()) layers.set(page, layer)
  else layers.delete(page)
  const group = groups.get(page)
  if (!group) return
  for (const range of group.ranges) highlights?.delete(range)
  group.ranges = pdfMatchRanges(layer, group.hits)
  if (!highlights && group.ranges.length && globalThis.CSS?.highlights && globalThis.Highlight) {
    highlights = new Highlight()
    highlights.priority = -2
    CSS.highlights.set(ALL, highlights)
  }
  for (const range of group.ranges) highlights?.add(range)
  if (group === active?.group) {
    paintHighlight(CURRENT, [group.ranges[active.index]], -1)
    scrollToMatch()
  }
}
function scrollToMatch() {
  const range = active.group.ranges[active.index]
  if (!pendingScroll || !range) return
  const { host } = props
  const { left, top } = pendingScroll
  pendingScroll = null
  // Don't undo a manual scroll while waiting for a lazy page.
  if (host.scrollLeft !== left || host.scrollTop !== top) return
  const rect = range.getClientRects()[0]
  if (!rect) return
  const box = host.getBoundingClientRect()
  host.scrollTop += rect.top + rect.height / 2 - box.top - host.clientHeight / 2
  if (rect.left < box.left || rect.right > box.left + host.clientWidth) {
    host.scrollLeft += rect.left + Math.min(rect.width, host.clientWidth) / 2 - box.left - host.clientWidth / 2
  }
}
// Scan from the focused page but number matches from page one.
function updateOrdinal() {
  ordinal.value = (active.group.before + active.index + earlier) % total.value + 1
}
async function choose(group, index) {
  const selection = { group, index }
  const samePage = group === active?.group && props.current === group.page && layers.has(group.page)
  active = selection
  updateOrdinal()
  pendingScroll = null
  paintHighlight(CURRENT, [group.ranges[index]], -1)
  // Stepping within a page shouldn't send the reader back to its top between hits.
  if (!samePage) jumping = props.revealPage(group.page)
  if (jumping) {
    const reached = await jumping
    if (active !== selection) return
    jumping = null
    if (!reached) return
  }
  pendingScroll = { left: props.host.scrollLeft, top: props.host.scrollTop }
  scrollToMatch()
}
function step(direction) {
  const { group, index } = active
  const next = index + direction
  if (next >= 0 && next < group.hits.length / 2) return choose(group, next)
  const adjacent = order[(group.position + direction + order.length) % order.length]
  return choose(adjacent, direction > 0 ? 0 : adjacent.hits.length / 2 - 1)
}

async function run() {
  clearTimeout(timer)
  timer = null
  controller = new AbortController()
  const { signal } = controller
  const first = props.current || 1
  for (const layer of props.host.querySelectorAll('.pdf-text-layer:not(:empty), .xfaLayer')) updateLayer(layer)
  observer.observe(props.host, { childList: true, subtree: true })
  for await (const result of search(query.value, first, signal)) {
    if (signal.aborted) return
    hasText.value ||= result.hasText
    failed.value ||= result.failed
    if (!result.hits.length) continue
    const group = { page: result.page, hits: result.hits, position: order.length, before: total.value, ranges: [] }
    groups.set(result.page, group)
    order.push(group)
    total.value += group.hits.length / 2
    if (result.page < first) earlier += group.hits.length / 2
    const layer = layers.get(result.page)
    if (layer) updateLayer(layer)
    if (!active) void choose(group, 0)
  }
  if (signal.aborted) return
  if (active) updateOrdinal()
  busy.value = false
}

function clear() {
  clearTimeout(timer)
  timer = null
  controller?.abort()
  observer.disconnect()
  layers.clear()
  groups.clear()
  order.length = earlier = 0
  active = pendingScroll = jumping = highlights = null
  paintHighlight(ALL, [])
  paintHighlight(CURRENT, [])
  total.value = ordinal.value = 0
  busy.value = hasText.value = failed.value = false
}
watch(query, value => {
  clear()
  if (!value.trim()) return
  busy.value = true
  timer = setTimeout(run, 180)
}, { flush: 'sync' })
watch(() => props.pdf, pdf => {
  close()
  search = createPdfSearch(pdf)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onEscape)
  clear()
})
defineExpose({ open })
</script>

<style scoped>
.pdf-find-toggle, .pdf-find-bar .n-button { flex: none; width: 22px; height: 22px; padding: 0; }
.pdf-find-toggle[aria-expanded="true"] { color: var(--nw-primary); }
.pdf-find-bar {
  position: absolute;
  top: calc(100% + 6px);
  left: -1px;
  display: flex;
  align-items: center;
  gap: 4px;
  width: min(340px, calc(100vw - 26px));
  padding: 6px 8px;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: var(--nw-glass-bg);
  backdrop-filter: var(--nw-glass-filter);
  box-shadow: var(--nw-shadow-raised);
}
.pdf-find-input { flex: 1; min-width: 0; }
.pdf-find-count { display: flex; align-items: center; gap: 4px; white-space: nowrap; font-size: calc(12px * var(--nw-ui-scale, 1)); }
</style>

<style>
::highlight(acelearn-find) { background-color: color-mix(in srgb, var(--nw-warning, #f59e0b) 32%, transparent); }
::highlight(acelearn-find-current) { background-color: color-mix(in srgb, var(--nw-warning, #f59e0b) 78%, transparent); }
</style>
