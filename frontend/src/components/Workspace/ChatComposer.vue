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
        :theme-overrides="COMPOSER_INPUT_THEME"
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
    <div ref="measureRef" class="composer-measure" aria-hidden="true" />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NIcon, NInput } from 'naive-ui'
import { ArrowUpOutline, StopCircleOutline } from '@vicons/ionicons5'
import { locale, t } from '@/i18n/Index.js'

import { COMPOSER_INPUT_THEME } from './composer-input.js'

const props = defineProps({
  placeholder: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  streaming: { type: Boolean, default: false },
})
const emit = defineEmits(['submit', 'stop'])

const text = ref('')
const inputRef = ref(null)
const composerRef = ref(null)
const measureRef = ref(null)
const isMultiline = ref(false)
const isNarrow = ref(false)
let composerObserver
let styleObserver
let measureFrame = 0
let disposed = false
let lastText, lastWidth, lastStyle, lastLocale
let lineStyle, lineHeight = 0

const isStacked = computed(() => isMultiline.value || isNarrow.value)
const canSend = computed(() => !props.disabled && text.value.trim().length > 0)
const textarea = () => inputRef.value?.textareaElRef ?? null

// Always measure at the inline layout's text width, even while stacked. The visible textarea gets wider when
// stacked, so using its current height/width would make the layout alternate between the two states.
const TEXT_METRICS = ['font', 'lineHeight', 'letterSpacing', 'wordSpacing', 'fontFeatureSettings',
  'fontVariationSettings', 'textIndent', 'textTransform', 'tabSize', 'direction', 'wordBreak', 'overflowWrap', 'hyphens']
function measureLayout() {
  measureFrame = 0
  const root = composerRef.value, input = textarea(), mirror = measureRef.value
  if (!root || !input || !mirror || root.clientWidth <= 0) return
  const style = getComputedStyle(root), textStyle = getComputedStyle(input)
  const leading = root.querySelector('.leading'), controls = root.querySelector('.controls')
  const wrapper = inputRef.value.$el.querySelector('.n-input-wrapper')
  const wrapperStyle = wrapper ? getComputedStyle(wrapper) : null
  const px = value => parseFloat(value) || 0
  const reserved = px(style.getPropertyValue('--composer-inline-left')) + px(style.getPropertyValue('--composer-inline-right'))
    + (leading?.getBoundingClientRect().width ?? 0) + (controls?.getBoundingClientRect().width ?? 0)
    + px(style.columnGap) * (leading ? 2 : 1)
  const inlineWidth = root.clientWidth - reserved
  const width = Math.max(1, inlineWidth - px(wrapperStyle?.paddingLeft) - px(wrapperStyle?.paddingRight)
    - px(textStyle.paddingLeft) - px(textStyle.paddingRight) - px(textStyle.borderLeftWidth) - px(textStyle.borderRightWidth))
  const metrics = TEXT_METRICS.map(key => textStyle[key]).join(';')
  isNarrow.value = inlineWidth < root.clientWidth / 2
  if (lastText === text.value && lastWidth === width && lastStyle === metrics && lastLocale === locale.value) return
  lastText = text.value; lastWidth = width; lastStyle = metrics; lastLocale = locale.value
  for (const key of TEXT_METRICS) mirror.style[key] = textStyle[key]
  mirror.style.width = `${width}px`
  if (lineStyle !== metrics || !lineHeight) {
    mirror.textContent = '\u200b'
    lineHeight = mirror.getBoundingClientRect().height
    lineStyle = metrics
  }
  // A terminal newline still occupies a line, just like Naive UI's autosize mirror.
  mirror.textContent = `${text.value}\u200b`
  isMultiline.value = lineHeight > 0 && mirror.getBoundingClientRect().height > lineHeight * 1.5
}

function scheduleMeasure() {
  if (!disposed && !measureFrame) measureFrame = requestAnimationFrame(measureLayout)
}
watch([text, locale], scheduleMeasure, { flush: 'post' })

onMounted(() => {
  scheduleMeasure()
  composerObserver = new ResizeObserver(scheduleMeasure)
  composerObserver.observe(composerRef.value)
  for (const element of composerRef.value.querySelectorAll('.leading, .controls')) composerObserver.observe(element)
  // Theme/font class changes may not resize a one-line textarea until its text is measured again.
  styleObserver = new MutationObserver(scheduleMeasure)
  for (let element = textarea(); element; element = element.parentElement) {
    styleObserver.observe(element, { attributes: true, attributeFilter: ['class', 'style', 'lang'] })
  }
  document.fonts?.addEventListener('loadingdone', scheduleMeasure)
  void document.fonts?.ready.then(scheduleMeasure)
})
onBeforeUnmount(() => {
  disposed = true
  cancelAnimationFrame(measureFrame)
  composerObserver?.disconnect()
  styleObserver?.disconnect()
  document.fonts?.removeEventListener('loadingdone', scheduleMeasure)
})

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
  --composer-inline-left: 16px;
  --composer-inline-right: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  position: relative;
  background: var(--nw-glass-bg, var(--nw-composer-bg));
  -webkit-backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  border: 1px solid var(--nw-border);
  border-radius: 999px;
  padding: 6px var(--composer-inline-right) 6px var(--composer-inline-left);
  width: 100%;
  box-shadow: var(--nw-composer-shadow);
  transition: border-radius 200ms ease, padding 200ms ease;
}
.composer:focus-within { border-color: var(--nw-primary); }
.composer.has-leading { --composer-inline-left: 8px; }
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
.composer-measure { position: absolute; top: 0; left: 0; visibility: hidden; pointer-events: none; padding: 0; border: 0; white-space: pre-wrap; }
</style>
