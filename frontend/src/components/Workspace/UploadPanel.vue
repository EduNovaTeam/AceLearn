<!--
  Default page (`/`): the courseware dialog centred in the right-hand area. One PDF / PPT (.pptx) / Word (.docx) /
  Markdown (.md) file, by click or drag and drop, of any size; the desktop app records where the file is instead of
  copying it. Opening it creates the session and jumps to /read/<id>.
-->
<template>
  <div class="upload-stage">
    <UpdateNotice />
    <div class="upload-dialog">
      <div class="upload-heading">
        <h1 class="upload-page-title">{{ t('upload.quickRead') }}</h1>
        <p class="upload-page-sub">{{ t('common.appTagline') }}</p>
      </div>
      <n-card class="upload-card" :bordered="true" size="large">
        <n-spin :show="uploading" :description="t('upload.opening')" @drop.capture="onDrop">
          <n-upload
            :file-list="fileList"
            :accept="UPLOAD_ACCEPT"
            :max="1"
            :multiple="false"
            :default-upload="false"
            :show-file-list="false"
            :disabled="disabled || uploading"
            :on-before-upload="beforeUpload"
            @update:file-list="onFileList"
          >
            <n-upload-dragger
              class="upload-dragger"
              data-testid="upload-dragger"
              :data-drop-text="t('upload.dropRelease')"
            >
              <div class="upload-icon">
                <n-icon :size="44" :component="CloudUploadOutline" />
              </div>
              <n-text class="upload-title">{{ t('upload.dragTitle') }}</n-text>
              <n-p depth="3" class="upload-hint">{{ t('upload.dragHint') }}</n-p>
              <div class="upload-kinds">
                <n-tag :bordered="false" size="small" type="error">PDF</n-tag>
                <n-tag :bordered="false" size="small" type="warning">PPT</n-tag>
                <n-tag :bordered="false" size="small" type="info">Word</n-tag>
                <n-tag :bordered="false" size="small" type="success">Markdown</n-tag>
              </div>
            </n-upload-dragger>
          </n-upload>
        </n-spin>
      </n-card>
      <p class="upload-promotion">
        {{ t('upload.promotion') }} <a href="https://suxue.pro" target="_blank" rel="noopener noreferrer">{{ t('upload.promotionLink') }}</a>
      </p>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import {
  NCard, NIcon, NP, NSpin, NTag, NText, NUpload, NUploadDragger, useMessage,
} from 'naive-ui'
import { CloudUploadOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import UpdateNotice from './UpdateNotice.vue'
import { documentKind, isLegacyOffice, UPLOAD_ACCEPT } from '@/lib/documents/kinds.js'

const props = defineProps({
  coordinator: { type: Object, required: true },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['uploaded'])

const message = useMessage()
const fileList = ref([])
const uploading = ref(false)

const rejection = (file) => (isLegacyOffice(file) ? t('workbench.legacyOffice') : t('workbench.unsupportedFile'))

// NUpload silently filters dropped files by `accept` and keeps only the first
// one; surface a message so the user knows what happened.
function onDrop(event) {
  if (props.disabled || uploading.value) return
  const files = Array.from(event.dataTransfer?.files || [])
  if (files.length > 1) message.warning(t('upload.oneFile'))
  if (files[0] && !documentKind(files[0])) message.error(rejection(files[0]))
}

function beforeUpload({ file }) {
  const raw = file.file
  if (!raw || !documentKind(raw)) {
    message.error(rejection(raw))
    return false
  }
  return true
}

async function onFileList(next) {
  // No file list is kept: one file at a time, cleared afterwards so the next
  // drop goes through validation again.
  const raw = next[next.length - 1]?.file
  fileList.value = []
  if (!raw || uploading.value) return
  uploading.value = true
  try {
    const sessionId = await props.coordinator.upload(raw)
    if (sessionId) emit('uploaded', sessionId)
  } finally {
    uploading.value = false
  }
}
</script>

<style scoped>
.upload-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  overflow: auto;
}
.upload-dialog { width: min(600px, 100%); }
.upload-heading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  margin-bottom: 20px;
  text-align: center;
}
.upload-page-title {
  margin: 0;
  font-size: calc(20px * var(--nw-ui-scale, 1));
  font-weight: 700;
  color: var(--nw-text-primary);
}
.upload-page-sub {
  margin: 0;
  font-size: calc(13px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary);
}
.upload-card {
  border-radius: var(--nw-radius);
  background: var(--nw-bg-elevated);
  box-shadow: var(--nw-shadow-control);
}
.upload-dragger {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 40px 24px 32px;
  border-radius: var(--nw-radius);
  background: transparent;
}
.upload-card:focus-within { outline: 2px solid var(--nw-primary); outline-offset: -2px; }
.upload-card:hover { border-color: var(--nw-border-hover); }
.upload-icon { color: var(--nw-primary); }
.upload-title { font-size: calc(16px * var(--nw-ui-scale, 1)); font-weight: 600; }
.upload-hint { margin: 0; font-size: calc(13px * var(--nw-ui-scale, 1)); }
.upload-promotion {
  margin: 16px 0 0;
  color: var(--nw-primary);
  font-size: calc(14px * var(--nw-ui-scale, 1));
  line-height: 1.6;
  text-align: center;
}
.upload-promotion a {
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
  white-space: nowrap;
}
/* NUpload adds n-upload--drag-over while dragging: cover the block and tell
   the user to release. */
.upload-dragger { position: relative; }
.upload-dragger::after {
  content: attr(data-drop-text);
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: inherit;
  background: color-mix(in srgb, var(--nw-primary) 8%, var(--nw-bg-elevated));
  box-shadow: inset 0 0 0 2px var(--nw-primary);
  color: var(--nw-text-primary);
  font-size: calc(18px * var(--nw-ui-scale, 1));
  font-weight: 600;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.18s ease;
}
.n-upload--drag-over .upload-dragger::after { opacity: 1; }
.upload-kinds { display: flex; gap: 6px; margin-top: 4px; }
</style>
