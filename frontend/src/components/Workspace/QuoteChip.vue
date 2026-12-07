<!--
  Quote chip: a single-line bubble showing the first 20 characters of the
  quoted text (ellipsis beyond). Clicking it jumps to the quoted text in the
  preview or the explanation; pending chips above the composer also have a remove button. The
  `pinned` variant is the focused page — always first, never removable.
-->
<template>
  <span
    class="quote-chip"
    :class="{ removable, pinned, draft }"
    :data-testid="pinned ? 'focus-page-chip' : draft ? 'draft-quote-chip' : 'quote-chip'"
    :data-kind="quote.kind"
    :data-page="quote.page"
  >
    <!-- 预引用只是提示：还没加入引用，不可点击。 -->
    <span v-if="draft" class="quote-chip-open" :title="t('chat.draftQuote')">
      <n-icon :size="14" :component="ChatbubbleEllipsesOutline" />
      <span class="quote-chip-text">{{ label }}</span>
    </span>
    <n-button
      v-else
      text
      class="quote-chip-open"
      :title="quote.text"
      :aria-label="pinned ? t('chat.backTo', { label: pageLabel(quote.page) }) : t('chat.openQuote', { text: label })"
      @click="emit('open', quote)"
    >
      <template #icon><n-icon :size="14" :component="pinned ? DocumentTextOutline : ChatbubbleEllipsesOutline" /></template>
      <span class="quote-chip-text">{{ label }}</span>
    </n-button>
    <n-button
      v-if="removable"
      text
      size="tiny"
      class="quote-chip-remove"
      :disabled="disabled"
      :aria-label="t('chat.removeQuote')"
      @click="emit('remove', quote)"
    >
      <template #icon><n-icon :size="14" :component="CloseOutline" /></template>
    </n-button>
  </span>
</template>

<script setup>
import { computed } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ChatbubbleEllipsesOutline, CloseOutline, DocumentTextOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { quoteLabel } from '@/lib/learning/quotes.js'
import { usePageLabel } from '@/lib/learning/page-label.js'

const props = defineProps({
  quote: { type: Object, required: true },
  removable: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  pinned: { type: Boolean, default: false },
  /** Pre-quote of the current selection: dashed, inert until 「引用」 is clicked. */
  draft: { type: Boolean, default: false },
})
const emit = defineEmits(['open', 'remove'])

const label = computed(() => quoteLabel(props.quote.text))
const pageLabel = usePageLabel()
</script>

<style scoped>
/* Attachment-card language (9px radius, info-panel fill), one line high. */
.quote-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  /* 横向滚动的卡片行里不压缩：按标签自身宽度排开，靠滚动看到其它卡片。 */
  flex: 0 0 auto;
  max-width: 100%;
  height: 30px;
  padding: 0 10px 0 8px;
  border-radius: 9px;
  border: 1px solid var(--nw-border, #e5e7eb);
  background: var(--nw-bg-info-panel, #f0f2f5);
  color: var(--nw-text-primary, #1f2329);
  font-size: 12.5px;
  transition: background 150ms;
}
.quote-chip.removable { padding-right: 6px; }
.quote-chip:hover { background: var(--nw-hover-surface, #f6f7f9); }
/* Naive UI buttons do not shrink (flex-shrink: 0): the label must give way so the × stays inside the chip. */
.quote-chip-open { flex: 0 1 auto; min-width: 0; max-width: 100%; color: inherit; font-size: inherit; }
.quote-chip-open :deep(.n-button__icon) { color: var(--nw-primary); }
.quote-chip-open :deep(.n-button__content) { min-width: 0; }
.quote-chip-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.quote-chip-remove { flex: 0 0 auto; color: var(--nw-text-tertiary); opacity: 0; transition: opacity 120ms; }
.quote-chip:hover .quote-chip-remove, .quote-chip:focus-within .quote-chip-remove { opacity: 1; }
@media (hover: none) { .quote-chip-remove { opacity: 1; } }
.quote-chip-remove:hover { color: var(--nw-danger); }
.quote-chip.pinned {
  border-color: color-mix(in srgb, var(--nw-primary) 35%, var(--nw-border));
  background: var(--nw-glass-active-bg, rgba(47, 107, 255, 0.12));
  color: var(--nw-primary);
  font-weight: 600;
}
.quote-chip.draft {
  border: 1px dashed var(--nw-primary);
  background: transparent;
  color: var(--nw-text-secondary);
}
.quote-chip.draft .quote-chip-open { display: inline-flex; align-items: center; gap: 4px; cursor: default; }
.quote-chip.draft .quote-chip-open > :first-child { color: var(--nw-primary); flex: 0 0 auto; }
</style>
