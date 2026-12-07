<template>
  <div class="question-editor glass-surface" data-testid="message-editor">
    <div v-if="draft.quotes.length || draft.screenshots.length || draftQuote" class="editor-attachments">
      <QuoteChip v-for="quote in draft.quotes" :key="quote.id" :quote="quote" removable :disabled="disabled"
        @open="emit('reveal-quote', quote)" @remove="emit('remove-quote', quote)" />
      <ScreenshotThumb v-for="(shot, index) in draft.screenshots" :key="shot.id" :src="shot.url" :index="index + 1"
        removable large :disabled="disabled" @remove="emit('remove-screenshot', shot)" />
      <QuoteChip v-if="draftQuote" :quote="draftQuote" draft />
    </div>
    <n-input ref="input" :value="draft.text" type="textarea" :autosize="{ minRows: 2, maxRows: 10 }" :bordered="false"
      :maxlength="4000" :disabled="disabled" :theme-overrides="COMPOSER_INPUT_THEME"
      :input-props="{ 'aria-label': t('messageActions.editText') }" @update:value="emit('update-text', $event)" @keydown="onKeydown" />
    <div class="editor-actions">
      <ComposerCaptureButton v-if="screenshotsEnabled" :disabled="disabled" :blocked="captureBlocked" :capturing="capturing"
        @capture="emit('capture')" />
      <n-button round data-testid="message-edit-cancel" :disabled="disabled" @click="emit('cancel')">{{ t('messageActions.cancel') }}</n-button>
      <n-button round type="primary" data-testid="message-edit-send" :disabled="!canSend" @click="submit">{{ t('messageActions.send') }}</n-button>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { NButton, NInput } from 'naive-ui'
import { t } from '@/i18n/Index.js'
import ComposerCaptureButton from './ComposerCaptureButton.vue'
import QuoteChip from './QuoteChip.vue'
import ScreenshotThumb from './ScreenshotThumb.vue'
import { COMPOSER_INPUT_THEME } from './composer-input.js'

const props = defineProps({
  draft: { type: Object, required: true },
  changed: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  draftQuote: { type: Object, default: null },
  screenshotsEnabled: { type: Boolean, default: false },
  captureBlocked: { type: String, default: '' },
  capturing: { type: Boolean, default: false },
})
const emit = defineEmits(['update-text', 'submit', 'cancel', 'capture', 'remove-quote', 'remove-screenshot', 'reveal-quote'])
const input = ref(null)
const canSend = computed(() => !props.disabled && !props.capturing && props.changed
  && props.draft.text.trim().length > 0 && props.draft.text.trim().length <= 4000)
function submit() { if (canSend.value) emit('submit', props.draft.text.trim()) }
function onKeydown(event) {
  if (event.isComposing || event.keyCode === 229 || props.disabled) return
  if (event.key === 'Escape') { event.preventDefault(); emit('cancel') }
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit() }
}
onMounted(() => input.value?.focus())
</script>

<style scoped>
.question-editor {
  width: 100%;
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid var(--nw-border);
  border-radius: 24px;
  background: var(--nw-glass-bg, var(--nw-composer-bg));
  color: var(--nw-text-primary);
}
.question-editor:focus-within { border-color: var(--nw-primary); }
.editor-attachments { display: flex; flex-wrap: nowrap; align-items: flex-end; gap: 8px; min-width: 0; max-width: 100%; overflow-x: auto; overflow-y: hidden; padding-bottom: 8px; }
.editor-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 10px; margin-top: 8px; }
.editor-actions > :deep(.n-button) { max-width: 100%; min-height: 34px; height: auto; padding-block: 6px; }
.editor-actions :deep(.n-button__content) { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
</style>
