<!--
  Screenshot button on the left of the chat composer (icon only, tooltip names it). It only emits `capture`; the
  learning area opens the region overlay, captures and attaches the image. Disabled with a reason (shown in the
  tooltip) when the question model does not accept images or the question already carries the maximum.
-->
<template>
  <n-tooltip trigger="hover">
    <template #trigger>
      <!-- Disabled buttons get no pointer events: the wrapper keeps the tooltip working. -->
      <span class="capture-trigger">
        <n-button
          quaternary
          circle
          class="capture-btn"
          data-testid="composer-capture"
          :loading="capturing"
          :disabled="disabled || !!blocked || capturing"
          :aria-label="t('chat.screenshot')"
          @click="emit('capture')"
        >
          <template #icon><n-icon :size="18" :component="CropOutline" /></template>
        </n-button>
      </span>
    </template>
    {{ blocked || (capturing ? t('chat.screenshotCapturing') : t('chat.screenshot')) }}
  </n-tooltip>
</template>

<script setup>
import { NButton, NIcon, NTooltip } from 'naive-ui'
import { CropOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'

defineProps({
  /** The chat is unavailable (no session loaded yet, or the app is busy). */
  disabled: { type: Boolean, default: false },
  /** Why a screenshot cannot be taken now ('' = it can); shown as the tooltip. */
  blocked: { type: String, default: '' },
  /** Capturing or uploading the previous screenshot. */
  capturing: { type: Boolean, default: false },
})
const emit = defineEmits(['capture'])
</script>

<style scoped>
.capture-trigger { display: inline-flex; }
.capture-btn { width: 32px; height: 32px; color: var(--nw-text-secondary); }
</style>
