<!--
  Takes the preview's place in the learning area when the session's courseware file is gone (moved, renamed or
  deleted on disk). The explanations and chats of the session stay usable around it; 「重新选择文件」 picks the
  file again (same type) and the session reopens with it.
-->
<template>
  <section class="doc-missing" data-testid="document-missing" :aria-label="t('preview.areaLabel')">
    <div class="doc-missing-card" role="alert">
      <n-icon :size="40" :component="DocumentTextOutline" class="doc-missing-icon" />
      <h2 class="doc-missing-title">{{ t('preview.missingTitle') }}</h2>
      <p class="doc-missing-name">{{ document.fileName }}</p>
      <p class="doc-missing-body">{{ t('preview.missingBody') }}</p>
      <p v-if="document.filePath" class="doc-missing-path" data-testid="document-missing-path">
        {{ t('preview.missingPath', { path: document.filePath }) }}
      </p>
      <n-button type="primary" data-testid="document-relink" :disabled="disabled" @click="input?.click()">
        <template #icon><n-icon :component="FolderOpenOutline" /></template>
        {{ t('preview.relink') }}
      </n-button>
      <input
        ref="input"
        type="file"
        class="doc-missing-input"
        data-testid="document-relink-input"
        :accept="KIND_ACCEPT[document.kind]"
        @change="onPick"
      >
    </div>
  </section>
</template>

<script setup>
import { ref } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { DocumentTextOutline, FolderOpenOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { KIND_ACCEPT } from '@/lib/documents/kinds.js'

defineProps({
  /** The missing document's view: { kind, missing: true, fileName, filePath }. */
  document: { type: Object, required: true },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['relink'])

const input = ref(null)

function onPick(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (file) emit('relink', file)
}
</script>

<style scoped>
.doc-missing {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
  padding: 24px;
  background: var(--nw-bg-alt);
}
.doc-missing-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: 420px;
  text-align: center;
}
.doc-missing-icon { color: var(--nw-text-tertiary); }
.doc-missing-title { margin: 4px 0 0; font-size: calc(17px * var(--nw-ui-scale, 1)); font-weight: 700; color: var(--nw-text-primary); }
.doc-missing-name { margin: 0; font-size: calc(14px * var(--nw-ui-scale, 1)); color: var(--nw-text-secondary); overflow-wrap: anywhere; }
.doc-missing-body { margin: 0; font-size: calc(13px * var(--nw-ui-scale, 1)); line-height: 1.7; color: var(--nw-text-tertiary); }
.doc-missing-path { margin: 0 0 8px; font-size: calc(12px * var(--nw-ui-scale, 1)); color: var(--nw-text-tertiary); overflow-wrap: anywhere; }
.doc-missing-input { display: none; }
</style>
