<template>
  <n-button
    text size="small" class="doc-find-toggle" data-testid="pdf-find-toggle" data-shortcut="pdfFind"
    data-tooltip :aria-label="t('find.open')" :aria-expanded="shown" @click="shown ? close() : open()"
  >
    <template #icon><n-icon :component="SearchOutline" /></template>
  </n-button>
  <div v-if="shown" class="doc-find-bar" role="search" :aria-label="t('find.open')" data-testid="pdf-find-bar">
    <n-input
      ref="input" v-model:value="query" size="small" class="doc-find-input" data-testid="pdf-find-input"
      :placeholder="t('find.input')" :input-props="{ 'aria-label': t('find.input'), spellcheck: false }"
      @keydown="onInputKey"
    />
    <span role="status" class="doc-find-count" data-testid="pdf-find-count">
      <n-spin v-if="busy" :size="14" :aria-label="t('find.searching')" />
      <template v-else-if="total">{{ t('find.count', { current: ordinal, total }) }}</template>
      <template v-else-if="query.trim() && !failed">{{ t(hasText ? 'find.none' : 'find.noText') }}</template>
      <span v-if="failed" data-tooltip :aria-label="t('find.failed')" role="img"><n-icon :component="AlertCircleOutline" /></span>
    </span>
    <n-button text size="small" data-testid="pdf-find-previous" :disabled="!total" data-tooltip
      :aria-label="t('find.previous')" @mousedown.prevent @click="step(-1)">
      <template #icon><n-icon :component="ChevronUpOutline" /></template>
    </n-button>
    <n-button text size="small" data-testid="pdf-find-next" :disabled="!total" data-tooltip
      :aria-label="t('find.next')" @mousedown.prevent @click="step(1)">
      <template #icon><n-icon :component="ChevronDownOutline" /></template>
    </n-button>
    <n-button text size="small" data-testid="pdf-find-close" data-tooltip :aria-label="t('find.close')" @click="close">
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
import { createDocumentSearch, pdfMatchRanges } from '@/lib/documents/find.js'

const props = defineProps({
  document: { type: Object, required: true },
  host: { type: Object, required: true },
  current: { type: Number, required: true },
  revealPage: { type: Function, required: true },
})
const emit = defineEmits(['searching', 'match'])
const shown = ref(false), input = ref(null), query = ref('')
const busy = ref(false), hasText = ref(false), failed = ref(false)
const total = ref(0), ordinal = ref(0)
const ALL = 'acelearn-find', CURRENT = 'acelearn-find-current'
const layers = new Map(), groups = new Map(), order = []
let search = createDocumentSearch(props.document)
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

// Re-index a redrawn source diagram, but never index the translated clone. PDF layers
// can appear after a jump, be replaced on zoom, or be discarded when scrolled away.
const observer = new MutationObserver(records => {
  if (props.document.office) return schedule(query.value)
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
  highlight(group)
}
function highlight(group) {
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
  if (host.scrollLeft === left && host.scrollTop === top) emit('match', active.group.page, range)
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
  if (props.document.office) {
    emit('match', group.page, group.ranges[index])
    return
  }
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
  if (props.document.office) {
    observer.observe(props.document.office.container, { childList: true, characterData: true, subtree: true })
  } else {
    for (const layer of props.host.querySelectorAll('.pdf-text-layer:not(:empty), .xfaLayer')) updateLayer(layer)
    observer.observe(props.host, { childList: true, subtree: true })
  }
  for await (const result of search(query.value, first, signal)) {
    if (signal.aborted) return
    hasText.value ||= result.hasText
    failed.value ||= result.failed
    if (!result.hits.length) continue
    const group = { page: result.page, hits: result.hits, position: order.length, before: total.value, ranges: result.ranges ?? [] }
    groups.set(result.page, group)
    order.push(group)
    total.value += group.hits.length / 2
    if (result.page < first) earlier += group.hits.length / 2
    if (result.ranges) highlight(group)
    else if (layers.has(result.page)) updateLayer(layers.get(result.page))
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
function schedule(value) {
  clear()
  const searching = !!value.trim()
  emit('searching', searching)
  if (!searching) return
  busy.value = true
  timer = setTimeout(run, 180)
}
watch(query, schedule, { flush: 'sync' })
watch(() => props.document, document => {
  close()
  search = createDocumentSearch(document)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onEscape)
  clear()
})
defineExpose({ open })
</script>

<style scoped>
.doc-find-toggle, .doc-find-bar .n-button { flex: none; width: 22px; height: 22px; padding: 0; }
.doc-find-toggle[aria-expanded="true"] { color: var(--nw-primary); }
.doc-find-bar {
  position: absolute;
  top: calc(100% + 6px);
  left: -1px;
  display: flex;
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  width: min(340px, calc(var(--preview-width) - 24px));
  padding: 6px 8px;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: var(--nw-glass-bg);
  backdrop-filter: var(--nw-glass-filter);
  box-shadow: var(--nw-shadow-raised);
}
.doc-find-input { flex: 1; min-width: 0; }
.doc-find-count { display: flex; align-items: center; gap: 4px; white-space: nowrap; font-size: calc(12px * var(--nw-ui-scale, 1)); }
</style>

<style>
::highlight(acelearn-find) { background-color: color-mix(in srgb, var(--nw-warning, #f59e0b) 32%, transparent); }
::highlight(acelearn-find-current) { background-color: color-mix(in srgb, var(--nw-warning, #f59e0b) 78%, transparent); }
</style>
