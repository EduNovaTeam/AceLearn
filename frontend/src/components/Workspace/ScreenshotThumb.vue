<!--
  One screenshot attached to a question: a thumbnail that opens the full image (Naive UI image preview).
  Pending thumbnails above the composer are chip-sized (30px high, like quote chips) and can be removed; the ones
  above a sent question are larger.
-->
<template>
  <span class="shot" :class="{ pending: removable && !large, large }" :data-testid="removable ? 'screenshot-chip' : 'message-screenshot'">
    <n-image
      class="shot-image"
      :src="src"
      object-fit="cover"
      :img-props="{ alt: t('chat.screenshotAlt', { index }) }"
      :show-toolbar-tooltip="false"
    />
    <n-button
      v-if="removable"
      text
      size="tiny"
      class="shot-remove"
      :disabled="disabled"
      :aria-label="t('chat.removeScreenshot')"
      data-tooltip
      @click="emit('remove')"
    >
      <template #icon><n-icon :size="14" :component="CloseOutline" /></template>
    </n-button>
  </span>
</template>

<script setup>
import { NButton, NIcon, NImage } from 'naive-ui'
import { CloseOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'

defineProps({
  src: { type: String, required: true },
  /** 1-based position among the question's screenshots (alt text). */
  index: { type: Number, default: 1 },
  /** Pending above the composer: chip-sized with a remove button. */
  removable: { type: Boolean, default: false },
  large: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['remove'])
</script>

<style scoped>
.shot {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
  border-radius: var(--nw-radius);
  border: 1px solid var(--nw-border-control);
  background: var(--nw-bg-elevated);
  overflow: hidden;
}
.shot-image { display: block; cursor: zoom-in; }
.shot-image :deep(img) { display: block; width: 120px; height: 80px; }
.shot.pending { height: 30px; padding: 2px 6px 2px 2px; }
.shot.pending .shot-image :deep(img) { width: 40px; height: 24px; border-radius: var(--nw-radius); }
.shot:hover { border-color: var(--nw-border-hover); }
.shot.large { position: relative; }
.shot.large .shot-image :deep(img) { width: 80px; height: 80px; }
.shot.large .shot-remove { position: absolute; top: 2px; right: 2px; border-radius: 50%; background: var(--nw-bg-base); }
.shot-remove { color: var(--nw-text-tertiary); opacity: 0; transition: opacity 120ms; }
.shot:hover .shot-remove, .shot:focus-within .shot-remove { opacity: 1; }
@media (hover: none) { .shot-remove { opacity: 1; } }
.shot-remove:hover { color: var(--nw-danger); }
</style>
