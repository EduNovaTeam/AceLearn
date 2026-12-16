<template>
  <n-popover v-if="sections.length" v-model:show="open" trigger="click" placement="bottom-start" :show-arrow="false" raw>
    <template #trigger>
      <n-button ref="trigger" text size="small" data-testid="pdf-outline-toggle" :aria-expanded="open"
        :aria-label="t('pdf.navigation')" data-tooltip>
        <template #icon><n-icon :component="ListOutline" /></template>
      </n-button>
    </template>
    <div ref="panel" class="pdf-navigation" data-testid="pdf-navigation" @keydown="keyDown">
      <div class="pdf-sections">
        <button v-for="key in sections" :key="key" class="nw-tab" :class="{ active: key === section }"
          type="button" :aria-pressed="key === section" :data-testid="`pdf-${key}-tab`" @click="tab = key">{{ t(`pdf.${key}`) }}</button>
      </div>
      <div :key="section" class="pdf-rows">
        <template v-if="section === 'outline'">
          <div v-for="row in rows" :key="row.id" class="outline-row" :style="{ paddingInlineStart: `${Math.min(row.depth, 10) * 14}px` }">
            <button v-if="row.item.items.length" type="button" class="outline-fold nw-tab" :aria-expanded="!closed.has(row.item)"
              :aria-label="t(closed.has(row.item) ? 'pdf.expand' : 'pdf.collapse', { title: row.item.title })" @click="fold(row.item)">
              <n-icon :component="closed.has(row.item) ? ChevronForwardOutline : ChevronDownOutline" />
            </button>
            <button type="button" class="pdf-row nw-tab" data-testid="pdf-outline-item" :data-tooltip="row.item.title"
              :class="{ leaf: !row.item.items.length, bold: row.item.bold, italic: row.item.italic }"
              :aria-current="row.page === current ? 'page' : undefined" @click="choose(row.item)">
              <span>{{ row.item.title || t('pdf.untitled') }}</span>
              <small v-if="row.page">{{ reader.labels[row.page - 1] || row.page }}</small>
            </button>
          </div>
        </template>
        <template v-else-if="section === 'layers'">
          <div v-for="(layer, i) in layers" :key="i" class="pdf-layer" :style="{ paddingInlineStart: `${8 + Math.min(layer.depth, 10) * 14}px` }">
            <n-checkbox v-if="layer.id" :checked="layer.visible" @update:checked="value => reader.toggleLayer(layer.id, value)">{{ layer.name }}</n-checkbox>
            <strong v-else>{{ layer.name }}</strong>
          </div>
        </template>
        <template v-else>
          <button v-for="file in reader.attachments" :key="file.id" type="button" class="pdf-row nw-tab" data-testid="pdf-attachment"
            :data-tooltip="file.description || file.filename" @click="reader.download(file)">
            <span>{{ file.filename }}</span><n-icon :component="DownloadOutline" />
          </button>
        </template>
      </div>
      <n-button v-if="reader.forms" size="small" block secondary data-testid="pdf-save-form" @click="reader.saveForm(fileName)">
        {{ t('pdf.saveForm') }}
      </n-button>
    </div>
  </n-popover>
  <template v-if="reader.canBack || reader.canForward">
    <n-button v-for="step in [-1, 1]" :key="step" text size="small" :disabled="step < 0 ? !reader.canBack : !reader.canForward"
      :data-testid="step < 0 ? 'pdf-back' : 'pdf-forward'" :aria-label="t(step < 0 ? 'pdf.back' : 'pdf.forward')" data-tooltip
      @click="reader.history(step)">
      <template #icon><n-icon :component="step < 0 ? ArrowBackOutline : ArrowForwardOutline" /></template>
    </n-button>
  </template>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowReactive, watch } from 'vue'
import { NButton, NCheckbox, NIcon, NPopover } from 'naive-ui'
import { ArrowBackOutline, ArrowForwardOutline, ChevronDownOutline, ChevronForwardOutline, DownloadOutline, ListOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'

const props = defineProps({
  reader: { type: Object, required: true },
  pdf: { type: Object, required: true },
  current: { type: Number, required: true },
  fileName: { type: String, required: true },
})
const open = ref(false), tab = ref(''), trigger = ref(null), panel = ref(null)
const closed = shallowReactive(new Set())
const layers = computed(() => {
  const config = props.reader.layers
  if (!config) return []
  const result = []
  function append(order, depth) {
    for (const entry of order) {
      if (typeof entry === 'string') {
        const group = config.getGroup(entry)
        if (group) result.push({ id: entry, name: group.name, visible: props.reader.visibility.get(entry), depth })
      } else {
        if (entry.name) result.push({ name: entry.name, depth })
        append(entry.order, depth + 1)
      }
    }
  }
  append(config.getOrder() ?? [], 0)
  return result
})
const sections = computed(() => {
  const keys = []
  if (props.reader.outline.length) keys.push('outline')
  if (layers.value.length) keys.push('layers')
  if (props.reader.attachments.length) keys.push('attachments')
  if (!keys.length && props.reader.forms) keys.push('forms')
  return keys
})
const section = computed(() => tab.value || sections.value[0])

// Flatten only expanded entries; never resolve every named destination just to display the menu.
const rows = computed(() => {
  if (!open.value || section.value !== 'outline') return []
  const result = []
  const stack = props.reader.outline.map(item => ({ item, depth: 0 })).reverse()
  while (stack.length) {
    const { item, depth } = stack.pop()
    const ref = Array.isArray(item.dest) && item.dest[0]
    const page = Number.isInteger(ref) ? ref + 1 : ref && props.pdf.cachedPageNumber(ref)
    result.push({ item, depth, page, id: result.length })
    if (!closed.has(item)) {
      for (let i = item.items.length - 1; i >= 0; --i) stack.push({ item: item.items[i], depth: depth + 1 })
    }
  }
  return result
})
function fold(item) {
  if (!closed.delete(item)) closed.add(item)
}
function close() {
  open.value = false
  trigger.value?.$el.focus({ preventScroll: true })
}
function choose(item) {
  if (item.items.length && !item.dest && !item.action && !item.url && !item.attachment && !item.setOCGState) return fold(item)
  close()
  void props.reader.activate(item)
}
function keyDown(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const buttons = panel.value.querySelectorAll('.pdf-row')
  if (!buttons.length) return
  event.preventDefault()
  const index = Array.prototype.indexOf.call(buttons, event.target)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1)
  buttons[Math.max(0, Math.min(next, buttons.length - 1))].focus()
}
function escape(event) {
  if (event.key !== 'Escape' || event.isComposing) return
  event.preventDefault()
  close()
}
watch(open, async shown => {
  if (!shown) return window.removeEventListener('keydown', escape, true)
  window.addEventListener('keydown', escape, true)
  await nextTick()
  const current = panel.value?.querySelector('[aria-current="page"]')
  const first = current ?? panel.value?.querySelector('.pdf-row, .n-checkbox, .n-button')
  first?.focus({ preventScroll: true })
  current?.scrollIntoView({ block: 'nearest' })
})
onBeforeUnmount(() => window.removeEventListener('keydown', escape, true))
</script>

<style scoped>
.pdf-navigation {
  width: min(340px, calc(100vw - 24px));
  padding: 6px;
  background: var(--nw-bg-elevated);
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  box-shadow: var(--nw-shadow-raised);
  color: var(--nw-text-primary);
  font-size: calc(13px * var(--nw-ui-scale, 1));
}
.pdf-sections, .outline-row, .pdf-row { display: flex; align-items: center; }
.pdf-sections { gap: 4px; padding-bottom: 5px; border-bottom: 1px solid var(--nw-border-soft); }
.pdf-navigation button.nw-tab { color: inherit; font: inherit; border: none; cursor: pointer; padding: 6px 8px; }
.pdf-rows { max-height: min(56vh, 440px); overflow-y: auto; overscroll-behavior: contain; margin-block: 4px; }
.pdf-row { width: 100%; min-width: 0; gap: 8px; text-align: start; }
.pdf-row span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pdf-row small { color: var(--nw-text-tertiary); font-variant-numeric: tabular-nums; }
.pdf-navigation .pdf-row[aria-current] { color: var(--nw-primary); }
.pdf-navigation .pdf-row.bold { font-weight: 600; }
.pdf-navigation .pdf-row.italic { font-style: italic; }
.outline-fold { flex: 0 0 24px; display: grid; place-content: center; }
.pdf-row.leaf { margin-inline-start: 24px; }
.pdf-layer { padding: 6px 8px; overflow-wrap: anywhere; }
</style>
