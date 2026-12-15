<!--
  Right-hand area of the main page. `/` shows the upload dialog centred in the
  area; `/read/<id>` shows the open session's learning area (explanation +
  file preview + chat). There is no header bar: the zoom percentage floats over
  the preview.
-->
<template>
  <div class="content-shell">
    <n-alert v-if="alert" type="warning" class="workspace-alert" :bordered="false">{{ alert }}</n-alert>
    <div v-if="app.settling" class="session-settling" role="status" data-testid="session-settling">
      {{ t('workbench.finishingGeneration') }}
    </div>
    <LearningArea
      v-if="showingDocument && app.activeSessionId && app.controller && app.document"
      :key="`${app.activeSessionId}:${app.installs}`"
      :coordinator="coordinator"
      :app="app"
    />
    <div v-else-if="routeSessionId || !app.ready" class="workspace-loading" role="status">
      <n-spin :size="28" />
    </div>
    <UploadPanel v-else :coordinator="coordinator" :disabled="!app.ready" @uploaded="(id) => emit('opened', id)" />
  </div>
</template>

<script setup>
import { computed, ref, watchEffect } from 'vue'
import { t } from '@/i18n/Index.js'
import { useRoute } from 'vue-router'
import { NAlert, NSpin } from 'naive-ui'
import { useExternalStore } from '@/composables/useExternalStore.js'
import './Workspace.css'
import LearningArea from './LearningArea.vue'
import UploadPanel from './UploadPanel.vue'

const props = defineProps({
  coordinator: { type: Object, required: true },
  app: { type: Object, required: true },
})
const emit = defineEmits(['opened'])

const route = useRoute()
const routeSessionId = computed(() => (route.name === 'read' ? String(route.params.sessionId) : null))
// Keep an already visible document until its graceful checkpoint releases it. A fresh upload must keep
// UploadPanel mounted until it emits the route change; installing its document alone must not swallow that event.
const showingDocument = ref(false)
watchEffect(() => {
  if (!props.app.activeSessionId) showingDocument.value = false
  else if (routeSessionId.value) showingDocument.value = true
}, { flush: 'sync' })
const snapshot = useExternalStore(() => props.app.controller)
const alert = computed(() => props.app.error || snapshot.value?.error || '')
</script>

<style scoped>
.session-settling {
  position: absolute;
  z-index: 20;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 24px);
  padding: 8px 12px;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: var(--nw-bg-elevated);
  box-shadow: var(--nw-shadow-raised);
  color: var(--nw-text-secondary);
  font-size: calc(12px * var(--nw-ui-scale, 1));
  pointer-events: none;
}
</style>
