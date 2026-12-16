<!--
  New-version notice in the top right corner of the new-conversation page (`/`). Shown only in the desktop app when
  the startup check found a newer release that cannot be installed in place (portable builds, macOS, Linux); the link
  opens its release page in the system browser, the close button hides the notice until the next launch.
  Windows NSIS updates report `installable: true` and are handled by UpdateDialog instead.
-->
<template>
  <div v-if="update && !closed" class="update-notice" data-testid="update-notice" role="status">
    <n-icon :size="16" :component="ArrowUpCircleOutline" class="update-icon" />
    <a
      class="update-link"
      data-testid="update-link"
      :href="update.url"
      target="_blank"
      rel="noopener noreferrer"
    >{{ t('upload.updateAvailable', { version: update.version }) }}</a>
    <n-button
      quaternary
      circle
      size="tiny"
      data-testid="update-close"
      :aria-label="t('upload.updateDismiss')"
      data-tooltip
      @click="close"
    >
      <template #icon><n-icon :size="14" :component="CloseOutline" /></template>
    </n-button>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ArrowUpCircleOutline, CloseOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { availableUpdate, dismissUpdate, updateDismissed } from '@/lib/update.js'

const update = ref(null)
const closed = ref(updateDismissed())

onMounted(async () => {
  if (closed.value) return
  const result = await availableUpdate()
  // NSIS installs use the global update dialog; other packages keep the release-page notice.
  if (result && !result.installable) update.value = result
})

async function close() {
  closed.value = true
  closed.value = await dismissUpdate()
}
</script>

<style scoped>
.update-notice {
  position: absolute;
  top: 16px;
  right: 16px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px 4px 12px;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: var(--nw-bg-elevated);
  box-shadow: var(--nw-shadow-raised);
  font-size: calc(13px * var(--nw-ui-scale, 1));
  line-height: 20px;
}
.update-icon { color: var(--nw-primary); }
.update-link {
  color: var(--nw-primary);
  font-weight: 600;
  text-decoration: none;
}
.update-link:hover { text-decoration: underline; }
</style>
