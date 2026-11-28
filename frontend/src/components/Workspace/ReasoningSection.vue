<!--
  The model's thinking above a chat answer, in the quick-answer thinking-row style: while the
  answer has not started, a spinner and a rotating label with the reasoning length
  (「思考中 · 已推理 N 字」); afterwards 「思考过程」. Collapsed by default; the chevron shows on
  hover and expands the raw reasoning text.
-->
<template>
  <div v-if="reasoning.trim()" class="reasoning" data-testid="message-reasoning">
    <div class="thinking-row">
      <n-spin v-if="active" :size="14" class="generation-spinner" aria-hidden="true" />
      <button
        type="button"
        class="thinking-toggle"
        data-testid="message-reasoning-toggle"
        :aria-expanded="open"
        :aria-label="open ? t('chat.collapseThinking') : t('chat.expandThinking')"
        @click="open = !open"
      >
        <span :key="active ? rotateIndex : 'done'" class="thinking-label reasoning-label">{{ label }}</span>
        <n-icon class="thinking-toggle-icon" :class="{ 'is-open': open }" :size="14" :component="ChevronForwardOutline" />
      </button>
    </div>
    <Transition name="thinking-expand">
      <div v-if="open" class="thinking-content-panel" data-testid="message-reasoning-content">
        <pre class="thinking-content">{{ reasoning }}</pre>
      </div>
    </Transition>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { NIcon, NSpin } from 'naive-ui'
import { ChevronForwardOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'

/** Rotating words of the quick-answer thinking row: 思考中 / 分析中 / 整理中 / 推演中. */
const THINK_LABELS = ['chat.reasoningThinking', 'chat.thinking.analyzing', 'chat.thinking.organizing', 'chat.thinking.reasoning']

const props = defineProps({
  reasoning: { type: String, default: '' },
  /** Reasoning is streaming and no answer text has arrived yet. */
  active: { type: Boolean, default: false },
})

const open = ref(false)
const rotateIndex = ref(0)
const label = computed(() => (props.active
  ? t('chat.reasoningProgress', { label: t(THINK_LABELS[rotateIndex.value]), count: props.reasoning.length })
  : t('chat.reasoningTitle')))

let rotation = null
function stopRotation() {
  if (rotation === null) return
  clearInterval(rotation)
  rotation = null
}
watch(() => props.active, (active) => {
  if (!active) {
    stopRotation()
    return
  }
  if (rotation === null) rotation = setInterval(() => { rotateIndex.value = (rotateIndex.value + 1) % THINK_LABELS.length }, 2500)
}, { immediate: true })
onBeforeUnmount(stopRotation)
</script>

<style scoped>
.thinking-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
/* The waiting row's label has a fixed width for its short rotating words; this one carries a count. */
.reasoning-label {
  width: auto;
  flex: 0 1 auto;
  max-width: min(620px, 72vw);
}
.thinking-toggle-icon {
  flex: 0 0 auto;
  opacity: 0;
  transition: opacity 150ms ease, transform 200ms ease;
}
.thinking-toggle-icon.is-open { transform: rotate(90deg); }
.thinking-toggle:hover .thinking-toggle-icon,
.thinking-toggle:focus-visible .thinking-toggle-icon { opacity: 1; }
.thinking-toggle:focus-visible {
  outline: 2px solid var(--nw-primary);
  outline-offset: 3px;
  border-radius: var(--nw-radius-sm, 8px);
}
.thinking-content-panel {
  margin: 6px 0 10px;
  padding: 0;
  max-height: 240px;
  overflow-y: auto;
}
.thinking-expand-enter-active,
.thinking-expand-leave-active {
  transition: max-height 0.28s ease, opacity 0.22s ease;
  overflow: hidden;
}
.thinking-expand-enter-from,
.thinking-expand-leave-to {
  max-height: 0;
  opacity: 0;
}
.thinking-expand-enter-to,
.thinking-expand-leave-from {
  max-height: 240px;
  opacity: 1;
}
.thinking-content {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--nw-font-mono, ui-monospace, 'SF Mono', Consolas, monospace);
  font-size: 12px;
  line-height: 1.6;
  color: var(--nw-text-secondary);
}
@media (hover: none) {
  .thinking-toggle-icon { opacity: 1; }
}
</style>
