<!-- NSIS alone exposes update state. Download progress is native; installation and its finish page belong to NSIS. -->
<template>
  <AppModal
    :show="visible"
    :title="t('updater.title')"
    width="min(430px, 92vw)"
    :show-close="false"
    :close-on-mask="false"
    :close-on-esc="false"
  >
    <div data-testid="update-dialog" aria-live="polite">
      <p v-if="phase === 'offer'" class="update-text" data-testid="update-offer">
        {{ version ? t('updater.available', { version }) : t('updater.availableUnknown') }}
      </p>
      <div v-else-if="phase === 'downloading'" class="update-stage" data-testid="update-downloading">
        <n-progress v-if="percent !== null" type="line" :percentage="percent" :height="8" :show-indicator="false" color="var(--nw-primary)" />
        <n-spin v-else size="small" />
        <p class="update-status" data-testid="update-progress">
          {{ percent === null ? t('updater.downloadingNoPercent') : t('updater.downloading', { percent: Math.floor(percent) }) }}
        </p>
        <p class="update-detail">{{ t('updater.downloadingDetail') }}</p>
      </div>
      <div v-else-if="phase === 'preparing'" class="update-stage" data-testid="update-preparing">
        <n-spin size="small" />
        <p class="update-status">{{ t('updater.preparing') }}</p>
        <p class="update-detail">{{ t('updater.preparingDetail') }}</p>
      </div>
      <div v-else-if="phase === 'installing'" class="update-stage" data-testid="update-installing">
        <n-spin size="small" />
        <p class="update-status">{{ t('updater.installing') }}</p>
        <p class="update-detail">{{ t('updater.installingDetail') }}</p>
      </div>
      <div v-else-if="phase === 'error'" class="update-stage" data-testid="update-error" role="alert">
        <p class="update-status">{{ errorText }}</p>
        <p class="update-detail">{{ t('updater.errorDetail') }}</p>
      </div>
    </div>
    <template v-if="phase === 'offer' || phase === 'error'" #footer>
      <div class="update-actions">
        <n-button data-testid="update-later" :disabled="working" @click="later">{{ t('updater.later') }}</n-button>
        <n-button v-if="phase === 'offer'" type="primary" data-testid="update-start" @click="startDownload">{{ t('updater.updateNow') }}</n-button>
        <n-button v-else type="primary" data-testid="update-retry" :disabled="working" @click="retry">{{ t('updater.retry') }}</n-button>
      </div>
    </template>
  </AppModal>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NProgress, NSpin } from 'naive-ui'
import { t } from '@/i18n/Index.js'
import { dismissUpdate } from '@/lib/update.js'
import AppModal from '@/components/AppModal.vue'

const props = defineProps({
  prepare: { type: Function, required: true },
  resume: { type: Function, required: true },
})
const state = ref(null)
const dismissed = ref(false)
const stage = ref('')
const failure = ref(null)
const downloading = ref(false)
const installing = ref(false)
const working = computed(() => downloading.value || installing.value)
const version = computed(() => state.value?.version ?? '')
const percent = computed(() => typeof state.value?.percent === 'number' ? state.value.percent : null)
const errorText = computed(() => failure.value?.message || t('updater.' + (failure.value?.kind ?? 'install') + 'Failed'))
const phase = computed(() => {
  if (failure.value) return 'error'
  if (stage.value) return stage.value
  const status = state.value?.status
  return status === 'available' ? 'offer' : ['downloading', 'installing'].includes(status) ? status : 'idle'
})
const visible = computed(() => !dismissed.value && phase.value !== 'idle')
let api
let revision = -1
let operation = 0
let unsubscribe
let disposed = false
let held = false

function release() {
  if (!held) return
  held = false
  props.resume()
}

function accept(next) {
  // Unsupported/null snapshots cannot erase a state already delivered by an event.
  if (disposed || !next || next.revision <= revision || state.value?.status === 'dismissed') return
  revision = next.revision
  state.value = next
  if (next.status === 'dismissed' || next.status === 'error') {
    operation += 1
    if (next.status === 'dismissed') dismissed.value = true
    failure.value = next.status === 'error' ? { kind: next.error } : null
    stage.value = ''
    release()
  } else if (next.status === 'downloaded' && !failure.value) {
    void beginInstall()
  }
}

onMounted(async () => {
  api = window.deckrush
  if (typeof api?.getUpdateState !== 'function') return
  unsubscribe = api.onUpdateState(accept)
  try {
    accept(await api.getUpdateState())
  } catch {
    // A failed startup lookup is silent, matching the existing release notice.
  }
})
onBeforeUnmount(() => {
  disposed = true
  operation += 1
  unsubscribe?.()
  release()
})

// The modal keeps its old buttons alive during the leave transition. Check the live phase on every action.
async function later() {
  if (disposed || dismissed.value || working.value || (phase.value !== 'offer' && !failure.value)) return
  dismissed.value = true
  if (!await dismissUpdate() && !disposed && state.value?.status !== 'dismissed') dismissed.value = false
}

async function startDownload() {
  if (disposed || dismissed.value || working.value || (phase.value !== 'offer' && failure.value?.kind !== 'download')) return
  const attempt = ++operation
  downloading.value = true
  failure.value = null
  stage.value = 'downloading'
  try {
    await api.downloadUpdate()
  } catch {
    if (!disposed && attempt === operation) {
      failure.value = { kind: 'download' }
      stage.value = ''
    }
  } finally {
    downloading.value = false
  }
}

async function beginInstall() {
  if (disposed || dismissed.value || installing.value || stage.value === 'installing') return
  const attempt = ++operation
  installing.value = true
  failure.value = null
  stage.value = 'preparing'
  let kind = 'prepare'
  try {
    await props.prepare()
    if (disposed || attempt !== operation) {
      props.resume()
      return
    }
    held = true
    kind = 'install'
    stage.value = 'installing'
    await api.installUpdate()
    // Stay here until the process exits. Downloaded or a successful IPC reply is NOT installation completion.
  } catch (cause) {
    if (disposed || attempt !== operation) return
    if (kind === 'prepare') props.resume()
    else release()
    failure.value = { kind, message: kind === 'prepare' && cause instanceof Error ? cause.message : '' }
    stage.value = ''
  } finally {
    installing.value = false
  }
}

function retry() {
  if (disposed || dismissed.value || working.value || !failure.value) return
  if (failure.value.kind === 'download') void startDownload()
  else void beginInstall()
}
</script>

<style scoped>
.update-text { margin: 0; font-size: calc(13px * var(--nw-ui-scale, 1)); line-height: 1.7; color: var(--nw-text-secondary); }
.update-stage { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 6px 0; text-align: center; }
.update-stage :deep(.n-progress) { width: 100%; }
.update-status { margin: 0; font-size: calc(14px * var(--nw-ui-scale, 1)); font-weight: 600; color: var(--nw-text-primary); }
.update-detail { margin: 0; font-size: calc(12px * var(--nw-ui-scale, 1)); line-height: 1.7; color: var(--nw-text-secondary); }
.update-actions { display: flex; justify-content: flex-end; gap: 10px; }
</style>
