<!--
  Capsule chat input on Naive UI controls: one pill row [leading][textarea][send] that switches to the stacked
  two-row layout when the text wraps or the panel is narrow (text on top, leading and send below). Enter sends,
  Shift+Enter inserts a newline, IME composition never sends; while an answer streams the send button becomes the
  stop button. No file attachments (no add button, no file drop): quotes come from the preview and the explanation,
  and the `leading` slot holds the screenshot button.
-->
<template>
  <div ref="composerRef" class="composer glass-surface" :class="{ stacked: isStacked, 'has-leading': !!$slots.leading }">
    <div v-if="$slots.leading" class="leading">
      <slot name="leading" />
    </div>
    <div class="ta-wrap">
      <n-input
        ref="inputRef"
        v-model:value="text"
        type="textarea"
        class="ta"
        :autosize="{ minRows: 1, maxRows: 10 }"
        :bordered="false"
        :placeholder="placeholder || t('chat.placeholder')"
        :maxlength="4000"
        :disabled="disabled"
        :theme-overrides="INPUT_THEME"
        :input-props="{ 'aria-label': t('chat.inputLabel') }"
        @keydown.enter.exact="onEnter"
      />
    </div>
    <div class="controls">
      <n-button
        circle
        :type="streaming ? 'error' : 'primary'"
        :secondary="streaming"
        class="send-btn"
        :disabled="!streaming && !canSend"
        :aria-label="streaming ? t('chat.stop') : t('chat.send')"
        data-testid="composer-send"
        @click="streaming ? onStop() : submit()"
      >
        <template #icon>
          <n-icon :size="18" :component="streaming ? StopCircleOutline : ArrowUpOutline" />
        </template>
      </n-button>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NIcon, NInput } from 'naive-ui'
import { ArrowUpOutline, StopCircleOutline } from '@vicons/ionicons5'
import { locale, t } from '@/i18n/Index.js'

// Transparent, borderless textarea inside the glass capsule.
const INPUT_THEME = {
  color: 'transparent',
  colorFocus: 'transparent',
  colorDisabled: 'transparent',
  boxShadowFocus: 'none',
  paddingMedium: '0',
  heightMedium: '28px',
  fontSizeMedium: '14px',
  lineHeightTextarea: '1.5',
}

const props = defineProps({
  placeholder: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  streaming: { type: Boolean, default: false },
})
const emit = defineEmits(['submit', 'stop'])

const text = ref('')
const inputRef = ref(null)
const composerRef = ref(null)
const isMultiline = ref(false)
const isNarrow = ref(false)
let fixedControlsWidth = 0
let composerObserver = null

const isStacked = computed(() => isMultiline.value || isNarrow.value)
const canSend = computed(() => !props.disabled && text.value.trim().length > 0)
const textarea = () => inputRef.value?.textareaElRef ?? null

// Stack when the textarea would drop below half the capsule width.
// Once the text wraps, content owns the layout (avoids a width/height feedback loop).
function measureStacked() {
  if (isMultiline.value) return
  const el = composerRef.value
  const ta = inputRef.value?.$el
  if (!el || !ta) return
  const cw = el.getBoundingClientRect().width
  if (cw <= 0) return
  if (!isNarrow.value) {
    const tw = ta.getBoundingClientRect().width
    if (tw > 0) fixedControlsWidth = Math.max(0, cw - tw)
  }
  const threshold = fixedControlsWidth > 0 ? fixedControlsWidth * 2 : 240
  isNarrow.value = cw < threshold
}

function measureLines() {
  const el = textarea()
  if (el) isMultiline.value = el.offsetHeight > 44
}

watch(text, () => nextTick(measureLines))
watch(locale, () => nextTick(() => { measureLines(); measureStacked() }))

onMounted(() => {
  measureStacked()
  composerObserver = new ResizeObserver(() => measureStacked())
  composerObserver.observe(composerRef.value)
})
onBeforeUnmount(() => composerObserver?.disconnect())

function onEnter(event) {
  // Enter that confirms an IME candidate must not send.
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  submit()
}

function submit() {
  if (!canSend.value || props.streaming) return
  const message = text.value.trim()
  text.value = ''
  emit('submit', message)
}

function onStop() {
  if (props.streaming) emit('stop')
}

function focus() { inputRef.value?.focus() }
defineExpose({ focus })
</script>

<style scoped>
/* Chat composer capsule (glass pill, 999px radius; stacked = 18px two-row grid). */
.composer {
  display: flex;
  align-items: center;
  gap: 8px;
  position: relative;
  background: var(--nw-glass-bg, var(--nw-composer-bg));
  -webkit-backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  border: 1px solid var(--nw-border);
  border-radius: 999px;
  padding: 6px 8px 6px 16px;
  width: 100%;
  box-shadow: var(--nw-composer-shadow);
  transition: border-radius 200ms ease, padding 200ms ease;
}
.composer:focus-within { border-color: var(--nw-primary); }
.composer.has-leading { padding-left: 8px; }
.composer.stacked {
  display: grid;
  grid-template-columns: auto 1fr auto;
  grid-template-rows: auto auto;
  align-items: center;
  border-radius: 18px;
  padding: 10px 12px;
  row-gap: 6px;
  column-gap: 8px;
}
.composer.stacked .ta-wrap { grid-column: 1 / -1; grid-row: 1; width: 100%; }
.composer.stacked .leading { grid-column: 1; grid-row: 2; justify-self: start; }
.composer.stacked .controls { grid-column: 3; grid-row: 2; justify-self: end; }
.leading { display: inline-flex; align-items: center; flex: 0 0 auto; }
.ta-wrap {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
}
.ta { flex: 1 1 auto; min-width: 0; }
.controls { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.send-btn { width: 32px; height: 32px; }
</style>
