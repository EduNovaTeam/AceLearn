<!--
  The explanation column's title as a dropdown: 「第 n 页讲解」 with an arrow right after it opens the list of every
  page of the document (for Markdown, every heading section). Pages with an explanation read normally and offer
  regenerate; pages without one are greyed and offer generate; pages being explained show a spinner. Several pages
  can be explained at the same time. Clicking a page's name scrolls the preview to it. Esc closes the list.
-->
<template>
  <n-popover
    v-model:show="open"
    trigger="click"
    placement="bottom-start"
    :show-arrow="false"
    raw
    @update:show="onShow"
  >
    <template #trigger>
      <button
        type="button"
        class="page-menu-trigger nw-tab"
        :class="{ open, active: open }"
        data-testid="explanation-pages"
        ref="trigger"
        data-shortcut="directory"
        aria-haspopup="menu"
        :aria-expanded="open"
        :data-tooltip="t('explanation.pages')"
      >
        <span class="page-menu-title" data-testid="explanation-title">{{ title }}</span>
        <n-icon :size="14" :component="ChevronDownOutline" class="page-menu-arrow" />
      </button>
    </template>
    <div ref="listEl" class="page-menu" role="menu" data-testid="explanation-page-menu" @keydown="moveFocus">
      <div
        v-for="item in pages"
        :key="item.page"
        class="page-menu-row nw-tab"
        :class="[`is-${item.state}`, { 'is-current': item.page === current }]"
        role="none"
        data-testid="explanation-page-item"
        :data-page="item.page"
        :data-state="item.state"
      >
        <button
          type="button"
          class="page-menu-label"
          role="menuitem"
          :style="item.indent ? { paddingLeft: `${10 + item.indent * 14}px` } : null"
          :data-tooltip="item.label"
          @click="reveal(item.page)"
        >{{ item.label }}</button>
        <n-spin v-if="item.state === 'busy'" :size="14" class="page-menu-spin" data-testid="explanation-page-busy" />
        <n-button
          v-else
          quaternary
          circle
          size="tiny"
          class="page-menu-action"
          data-testid="explanation-page-action"
          :disabled="disabled"
          :aria-label="item.state === 'done' ? t('explanation.regenerate', { label: item.label }) : t('explanation.generate', { label: item.label })"
          :data-tooltip="item.state === 'done' ? t('explanation.regenerateShort') : t('explanation.generateShort')"
          @click="emit('explain', item.page)"
        >
          <template #icon><n-icon :size="14" :component="item.state === 'done' ? RefreshOutline : SparklesOutline" /></template>
        </n-button>
      </div>
    </div>
  </n-popover>
</template>

<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NIcon, NPopover, NSpin } from 'naive-ui'
import { ChevronDownOutline, RefreshOutline, SparklesOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'

defineProps({
  /** The column title (「第 n 页讲解」), shown as the dropdown's face. */
  title: { type: String, required: true },
  /** [{ page, label, state: 'done'|'busy'|'none', indent? }] in document order. */
  pages: { type: Array, required: true },
  /** The focused page (marked, and scrolled into view when the list opens). */
  current: { type: Number, default: 0 },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['explain', 'reveal-page'])

const open = ref(false)
const listEl = ref(null)
const trigger = ref(null)

async function show() {
  open.value = true
  await onShow(true)
  const list = listEl.value
  const item = list?.querySelector('.is-current .page-menu-label') ?? list?.querySelector('.page-menu-label')
  item?.focus({ preventScroll: true })
}
defineExpose({ show })

function moveFocus(event) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const row = event.target.closest('.page-menu-row')
  const next = event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling
  next?.querySelector('.page-menu-label')?.focus()
}

async function onShow(shown) {
  if (!shown) return
  await nextTick()
  const row = listEl.value?.querySelector('.page-menu-row.is-current')
  if (row && listEl.value) listEl.value.scrollTop = row.offsetTop - (listEl.value.clientHeight - row.offsetHeight) / 2
}

/** NPopover doesn't trap focus: handle Escape both on the trigger and inside the list. */
function onKeydown(event) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  open.value = false
  trigger.value?.focus({ preventScroll: true })
}
watch(open, (shown) => {
  if (shown) window.addEventListener('keydown', onKeydown)
  else window.removeEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

function reveal(page) {
  open.value = false
  trigger.value?.focus({ preventScroll: true })
  emit('reveal-page', page)
}
</script>

<style scoped>
.page-menu-trigger {
  flex: 0 1 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  margin: 0 0 0 -6px;
  padding: 4px 6px;
  border: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.page-menu-title { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.page-menu-arrow { flex: 0 0 auto; color: var(--nw-text-secondary); transition: transform 160ms ease; }
.page-menu-trigger.open .page-menu-arrow { transform: rotate(180deg); }
.page-menu {
  width: 280px;
  max-height: min(420px, 60vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: var(--nw-bg-elevated);
  box-shadow: var(--nw-shadow-raised);
}
.page-menu-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding-right: 4px;
}
.page-menu-row + .page-menu-row { margin-top: 2px; }
.page-menu-row.is-current .page-menu-label { font-weight: 600; }
.page-menu-label {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 10px;
  overflow: hidden;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: var(--nw-text-primary);
  font: inherit;
  font-size: calc(13px * var(--nw-ui-scale, 1));
  text-align: left;
  white-space: nowrap;
  text-overflow: ellipsis;
  cursor: pointer;
}
.page-menu-row.is-none .page-menu-label { color: var(--nw-text-tertiary); }
.page-menu-action { flex: 0 0 auto; color: var(--nw-text-secondary); }
.page-menu-row.is-none .page-menu-action { color: var(--nw-text-tertiary); }
.page-menu-spin { flex: 0 0 auto; margin: 0 5px; }
</style>
