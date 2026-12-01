<!--
  Right-hand area of the main page. `/` shows the upload dialog centred in the
  area; `/read/<id>` shows the open session's learning area (explanation +
  file preview + chat). There is no header bar: the zoom percentage floats over
  the preview.
-->
<template>
  <div class="content-shell">
    <n-alert v-if="alert" type="warning" class="workspace-alert" :bordered="false">{{ alert }}</n-alert>
    <LearningArea
      v-if="routeSessionId && app.activeSessionId === routeSessionId && app.controller && app.document"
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
import { computed } from 'vue'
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
const snapshot = useExternalStore(() => props.app.controller)
const alert = computed(() => props.app.error || snapshot.value?.error || '')
</script>
