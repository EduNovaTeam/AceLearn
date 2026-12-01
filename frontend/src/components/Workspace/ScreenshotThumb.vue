<!--
  One screenshot attached to a question: a thumbnail that opens the full image (Naive UI image preview).
  Pending thumbnails above the composer are chip-sized (30px high, like quote chips) and can be removed; the ones
  above a sent question are larger.
-->
<template>
  <span class="shot" :class="{ pending: removable }" :data-testid="removable ? 'screenshot-chip' : 'message-screenshot'">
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
      :aria-label="t('chat.removeScreenshot')"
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
})
const emit = defineEmits(['remove'])
</script>

<style scoped>
.shot {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
  border-radius: 9px;
  border: 1px solid var(--nw-border);
  background: var(--nw-bg-info-panel);
  overflow: hidden;
}
.shot-image { display: block; cursor: zoom-in; }
.shot-image :deep(img) { display: block; width: 120px; height: 80px; }
.shot.pending { height: 30px; padding: 2px 6px 2px 2px; }
.shot.pending .shot-image :deep(img) { width: 40px; height: 24px; border-radius: 6px; }
.shot-remove { color: var(--nw-text-tertiary); }
.shot-remove:hover { color: var(--nw-danger); }
</style>
