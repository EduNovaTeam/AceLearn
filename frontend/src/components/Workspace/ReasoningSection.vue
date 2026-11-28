<!--
  Collapsible 「思考过程」 / "Thinking" block shown above an answer when the model
  streamed reasoning. Collapsed by default; the header reads 「思考中…」 while the
  answer text has not arrived yet. Markdown/LaTeX use the shared renderer, but
  without a data-testid root so `message-content` stays unique to answer text.
-->
<template>
  <section v-if="visible" class="reasoning" data-testid="message-reasoning" :aria-busy="active">
    <button
      type="button"
      class="reasoning-toggle"
      data-testid="message-reasoning-toggle"
      :aria-expanded="open"
      @click="open = !open"
    >
      <n-icon :size="14" :component="open ? ChevronDownOutline : ChevronForwardOutline" />
      <span>{{ active ? t('chat.reasoningThinking') : t('chat.reasoningTitle') }}</span>
    </button>
    <div v-if="open" class="reasoning-body" data-testid="message-reasoning-content">
      <MarkdownContent :content="reasoning" :streaming="active" test-id="" />
    </div>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { NIcon } from 'naive-ui'
import { ChevronDownOutline, ChevronForwardOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import MarkdownContent from './MarkdownContent.vue'

const props = defineProps({
  reasoning: { type: String, default: '' },
  /** Reasoning is still streaming and no answer text has arrived yet. */
  active: { type: Boolean, default: false },
})

const open = ref(false)
const visible = computed(() => props.reasoning.trim().length > 0)
</script>

<style scoped>
.reasoning {
  margin: 0 0 10px;
  padding: 6px 10px 8px;
  border: 1px solid var(--nw-border-soft);
  border-radius: 10px;
  background: var(--nw-bg-alt);
}
.reasoning-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--nw-text-tertiary);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.reasoning-toggle:hover { color: var(--nw-text-secondary); }
.reasoning-body {
  margin-top: 6px;
  max-height: 260px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
/* Muted rendering: the reasoning is context, not the answer. */
.reasoning-body :deep(.markdown) {
  font-size: 13px;
  line-height: 1.65;
  color: var(--nw-text-tertiary);
}
.reasoning-body :deep(.markdown *) {
  color: inherit;
}
</style>
