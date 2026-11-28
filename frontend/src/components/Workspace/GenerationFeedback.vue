<!--
  Waiting feedback for one live request: `<n-spin :size="14" />` plus a
  rotating thinking label. Rendered only while the answer has no visible content
  yet; once visible content appears it stays hidden for the rest of the request.
-->
<template>
  <div v-if="!hidden" class="generation-feedback" data-testid="generation-feedback">
    <div class="thinking-row">
      <n-spin ref="spinner" :size="14" class="generation-spinner" data-testid="generation-spinner" aria-hidden="true" />
      <span role="status" aria-live="polite" aria-atomic="true">
        <span :key="rotateIndex" class="thinking-label">{{ label }}</span>
      </span>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NSpin } from 'naive-ui'
import { t } from '@/i18n/Index.js'

const THINK_LABELS = ['thinking', 'analyzing', 'organizing', 'reasoning']

const props = defineProps({
  hasVisibleContent: { type: Boolean, default: false },
})

const rotateIndex = ref(0)
const dismissed = ref(false)
const hidden = computed(() => props.hasVisibleContent || dismissed.value)
const label = computed(() => t(`chat.thinking.${THINK_LABELS[rotateIndex.value]}`))

// 减少动画偏好：NSpin 的 CSS 外圈由样式表停住，这里再暂停其 SVG（SMIL）描边动画，只留静态圆弧。
const spinner = ref(null)
function pauseSpinnerMotion() {
  if (typeof window === 'undefined' || !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const root = spinner.value?.$el
  for (const svg of root?.querySelectorAll?.('svg') ?? []) svg.pauseAnimations?.()
}

let rotation = null
function stopRotation() {
  if (rotation !== null) {
    clearInterval(rotation)
    rotation = null
  }
}

// Once this request has displayed an answer, finalization must not revive waiting.
watch(() => props.hasVisibleContent, (visible) => {
  if (!visible || dismissed.value) return
  dismissed.value = true
  stopRotation()
}, { flush: 'sync' })

watch(hidden, (isHidden) => {
  if (isHidden) {
    stopRotation()
    return
  }
  if (rotation === null) rotation = setInterval(() => { rotateIndex.value = (rotateIndex.value + 1) % THINK_LABELS.length }, 2500)
  void nextTick(pauseSpinnerMotion)
}, { immediate: true, flush: 'sync' })

onBeforeUnmount(stopRotation)
</script>
