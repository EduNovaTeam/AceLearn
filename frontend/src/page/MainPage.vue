<template>
  <main class="main-page">
    <!-- Server unreachable / database down: the service-unavailable state. -->
    <div v-if="unavailable" class="main-page-body unavailable-body">
      <div class="content-shell unavailable-shell">
        <div role="alert" class="workspace-alert">{{ t('account.serviceUnavailableAlert') }}</div>
        <div class="workspace-empty">
          <h2>{{ t('account.unavailableTitle', { appName: t('common.appName') }) }}</h2>
          <p>{{ t('account.unavailableBody') }}</p>
        </div>
      </div>
    </div>

    <div v-else-if="!coordinator || !app?.ready" class="main-page-body loading-body">
      <div class="content-shell loading-shell" role="status">{{ t('common.loading') }}</div>
    </div>

    <div v-else class="main-page-body" :class="{ 'navigation-top': sidebarPosition === 'top' }">
      <div ref="sidebarSlot" class="sidebar-slot" data-testid="sidebar-slot" :style="sidebarSlotStyle">
        <SideBar
          :pinned="Boolean(app?.sidebarPinned)"
          :hovered="hovered"
          :position="sidebarPosition"
          :sessions="sessionTabs"
          :active-session-id="app?.activeSessionId ?? null"
          :disabled="sidebarDisabled"
          @update:hovered="hovered = $event"
          @new-chat="onNewSession"
          @search-chat="showSearch"
          @open-settings="openSettingsWindow"
          @select-session="onSelectSession"
          @reorder="onReorder"
          @delete-session="onDeleteSession"
        />
      </div>
      <div
        v-if="!app?.sidebarPinned"
        class="navigation-edge"
        :class="{ top: sidebarPosition === 'top' }"
        data-testid="navigation-edge"
        aria-hidden="true"
        @pointerenter="hovered = true"
        @dragenter="hovered = true"
      />

      <div class="content-region">
        <WorkspaceContent :coordinator="coordinator" :app="app" @opened="openSession" />
      </div>
    </div>

    <PdfPassword ref="pdfPassword" />

    <!-- Windows NSIS 更新：挂在页面外壳上，不随路由变化。 -->
    <UpdateDialog
      v-if="coordinator && startupReady"
      :prepare="prepareUpdate"
      :resume="resumeUpdate"
    />
  </main>
</template>

<script setup>
import { locale, t } from '@/i18n/Index.js'
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import SideBar from '@/components/MainPage-components/SideBar.vue'
import WorkspaceContent from '@/components/Workspace/WorkspaceContent.vue'
import PdfPassword from '@/components/Workspace/PdfPassword.vue'
import UpdateDialog from '@/components/Workspace/UpdateDialog.vue'
import { useExternalStore } from '@/composables/useExternalStore.js'
import { ensureAppSettings, refreshAppSettings, useAppSettings } from '@/composables/useAppSettings.js'
import { openSearchWindow, openSettingsWindow, useWindowChannel } from '@/composables/useAppWindows.js'
import { useShortcuts } from '@/composables/useShortcuts.js'
import { adjacentTab } from '@/lib/shortcuts.js'
import { readingSettings } from '@/lib/learning/reading-settings.js'
import { UPLOAD_ACCEPT } from '@/lib/documents/kinds.js'
import { createSessionCoordinator } from '@/lib/pdf/session.js'
import { acknowledgeNativeDocument, onNativeDocumentsAvailable, pendingNativeDocuments, readNativeDocument } from '@/api/native-documents.js'
import { nativeDocumentInbox } from '@/lib/learning/native-inbox.js'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const { loadError, loading, settings: appSettings } = useAppSettings()
const unavailable = computed(() => !loading.value && Boolean(loadError.value))

// Only mirror the effective language after loading the saved preference, including changes to the system locale.
watch([() => appSettings.value?.language, locale], ([preference, language]) => {
  if (preference) window.deckrush?.syncMenuLanguage?.(language)
}, { immediate: true })

// The coordinator (and its learning store) only exists once the server has
// answered /api/settings; an unreachable server keeps the unavailable state.
// It must stay a plain object: a deep ref would proxy the pdf.js documents it
// holds, and their private fields throw through a Proxy.
const coordinator = shallowRef(null)
const pdfPassword = ref(null)
const startupReady = ref(false)
const app = useExternalStore(coordinator)
const learning = useExternalStore(() => app.value?.controller)
const sessionTabs = computed(() => (app.value?.sessions || []).map(session => (
  session.id === app.value?.activeSessionId
    ? { ...session, used: session.used || Boolean(learning.value?.messages?.length) }
    : session
)))
const sidebarSlot = ref(null)
const sidebarPosition = computed(() => app.value?.sidebarPosition === 'top' ? 'top' : 'left')
let inbox = null
let unsubscribeDocuments = null
let disposed = false

const hovered = ref(false)

const sidebarDisabled = computed(() => !app.value || !app.value.ready || Boolean(app.value.busy))
const sidebarSlotStyle = computed(() => {
  const top = sidebarPosition.value === 'top'
  const size = app.value?.sidebarPinned ? (top ? '52px' : '240px') : '0px'
  return { width: top ? '100%' : size, height: top ? size : '100%', flex: `0 0 ${size}`, position: 'relative' }
})

// Auxiliary windows must not restore sessions: initialization also stops interrupted generations.
const postWindow = useWindowChannel(async (data) => {
  if (data.type === 'saved') {
    const error = await refreshAppSettings()
    if (error && !disposed) message.error(error)
  } else if (data.type === 'pick-session' && typeof data.id === 'string') {
    if (sidebarDisabled.value || document.querySelector('[aria-modal="true"], .region-shot, .question-editor')) {
      postWindow({ type: 'reader-busy' })
    } else if (app.value.sessions.some(session => session.id === data.id)) {
      await openSession(data.id)
      if (!disposed) postWindow({ type: 'session-picked', id: data.id })
    } else {
      postWindow({ type: 'sessions-changed' })
    }
  } else if (data.type === 'ready') {
    sendNavigation()
  } else if (app.value?.ready) {
    if (data.type === 'pin' && typeof data.value === 'boolean') onPin(data.value)
    if (data.type === 'position' && ['left', 'top'].includes(data.value)) onSidebarPosition(data.value)
  }
})
function sendNavigation() {
  const { ready, busy, sidebarPinned, sidebarPosition } = app.value || {}
  postWindow({ type: 'navigation', ready, busy, sidebarPinned, sidebarPosition })
}
watch([() => app.value?.ready, () => app.value?.busy, () => app.value?.sidebarPinned, sidebarPosition], sendNavigation)

watch(() => app.value?.sessions, () => postWindow({ type: 'sessions-changed' }))

function showSearch() {
  openSearchWindow()
  postWindow({ type: 'focus-search' })
}

function onPin(value) {
  hovered.value = false
  if (!value && sidebarSlot.value?.contains(document.activeElement)) document.activeElement?.blur()
  void coordinator.value?.setPinned(Boolean(value))
}

function onSidebarPosition(value) {
  hovered.value = false
  void coordinator.value?.setSidebarPosition(value)
}

// Windows NSIS update dialog: save and lock the open session before installing, unlock on failure.
const prepareUpdate = () => coordinator.value?.prepareUpdate()
const resumeUpdate = () => coordinator.value?.resumeAfterUpdate()

async function onReorder(ids) {
  await coordinator.value?.reorder(ids)
  if (app.value?.error) message.error(app.value.error)
}

function openDocuments() {
  // Electron keeps its native multi-file dialog and ordered inbox. The browser uses the same upload path as a drop.
  if (window.deckrush?.openDocuments) return window.deckrush.openDocuments()
  const picker = document.createElement('input')
  picker.type = 'file'
  picker.accept = UPLOAD_ACCEPT
  picker.onchange = async () => {
    const file = picker.files[0]
    if (file && !disposed) await openSession(await coordinator.value.upload(file))
  }
  picker.click()
}

function switchSession(step) {
  const next = adjacentTab(app.value.sessions, app.value.activeSessionId, step)
  if (next) onSelectSession(next)
}

// Only Settings changes the saved pin mode.
async function toggleSidebar() {
  if (app.value.sidebarPinned) return
  hovered.value = !hovered.value
  if (hovered.value) {
    await nextTick()
    sidebarSlot.value?.querySelector('button:not([disabled])')?.focus()
  } else if (sidebarSlot.value?.contains(document.activeElement)) document.activeElement?.blur()
}

useShortcuts({
  settings: openSettingsWindow,
  search: showSearch,
  open: openDocuments,
  sidebar: toggleSidebar,
  newSession: onNewSession,
  nextSession: () => switchSession(1),
  previousSession: () => switchSession(-1),
}, () => !sidebarDisabled.value)

function onNavigationKey(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !app.value?.ready) return
  if (hovered.value && !document.querySelector('[aria-modal="true"], .page-menu-trigger.open')) {
    void toggleSidebar()
  }
}

// 「新建会话」= 回到默认页（上传课件）；会话只在上传课件后创建。
function onNewSession() {
  if (route.name !== 'main') router.push('/')
}

async function openSession(sessionId) {
  if (sessionId && routeSessionId.value !== sessionId) await router.push(`/read/${sessionId}`)
}

function onSelectSession(session) {
  openSession(session.id)
}


async function onDeleteSession(sessionId) {
  const sessions = app.value?.sessions || []
  const index = sessions.findIndex(session => session.id === sessionId)
  const next = (sessions[index + 1] ?? sessions[index - 1])?.id
  const wasOpen = await coordinator.value?.remove(sessionId)
  if (app.value?.error) message.error(app.value.error)
  else if (wasOpen) await router.replace(next ? `/read/${next}` : '/')
}

// The route is the only session source: `/` opens nothing, `/read/<id>` opens
// that session, and a session that cannot be opened returns to the default page.
const routeSessionId = computed(() => (route.name === 'read' ? String(route.params.sessionId) : null))
async function syncRoute() {
  if (!coordinator.value) return
  const target = routeSessionId.value
  const opened = await coordinator.value.open(target)
  if (!disposed && !opened && routeSessionId.value === target) {
    if (opened !== null) message.error(app.value?.error || t('workbench.sessionMissing'))
    const active = app.value?.activeSessionId
    await router.replace(active ? `/read/${active}` : '/')
  }
}
// Initial restoration already calls syncRoute below. A duplicate open would prompt again after cancellation.
let followRoutes = false
watch(routeSessionId, () => { if (followRoutes) void syncRoute() })

defineExpose({ onPin, syncRoute })

function reportOpenError(cause, document) {
  const error = cause instanceof Error ? cause.message : t('workbench.storageFailed')
  message.error(document ? t('workbench.openFileFailed', { name: document.name, error }) : error)
}

onMounted(async () => {
  window.addEventListener('keydown', onNavigationKey)
  await ensureAppSettings()
  if (unavailable.value || disposed) return
  coordinator.value = markRaw(createSessionCoordinator(request => {
    if (disposed) request.respond(null)
    else pdfPassword.value.ask(request)
  }))
  await nextTick()
  if (disposed) return
  await coordinator.value.restore?.()
  if (disposed) return
  inbox = nativeDocumentInbox({
    list: pendingNativeDocuments,
    read: readNativeDocument,
    acknowledge: acknowledgeNativeDocument,
    open: async (blob, document) => {
      const id = await coordinator.value.upload(new File([blob], document.name, { type: blob.type }), { path: document.path })
      if (disposed) return
      if (!id && app.value?.error) throw new Error(app.value.error)
      if (id) await openSession(id)
    },
    onError: reportOpenError,
  })
  unsubscribeDocuments = onNativeDocumentsAvailable(() => { void inbox.drain().catch(reportOpenError) })
  // Explicit OS opens take precedence over restoring the last session.
  const received = await inbox.drain().catch(cause => { reportOpenError(cause); return true })
  if (disposed) return
  const last = app.value?.lastSessionId
  if (!received && readingSettings(appSettings.value).restoreLastSession && route.name === 'main' && last
    && app.value.sessions.some(session => session.id === last)) {
    await router.replace(`/read/${last}`)
  }
  if (disposed) return
  followRoutes = true
  await syncRoute()
  if (!disposed) startupReady.value = true
})

onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('keydown', onNavigationKey)
  unsubscribeDocuments?.()
  inbox?.dispose()
  coordinator.value?.close?.()
})
</script>

<style scoped>
.main-page {
  width: 100vw;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--nw-bg-base);
}
.main-page-body {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
.main-page-body.navigation-top { flex-direction: column; }
.navigation-edge { position: absolute; z-index: 60; top: 0; left: 0; width: 4px; height: 100%; }
.navigation-edge.top { width: 100%; height: 4px; }
.sidebar-slot {
  min-width: 0;
  min-height: 0;
  transition: width 200ms ease, height 200ms ease, flex-basis 200ms ease;
}
@media (prefers-reduced-motion: reduce) { .sidebar-slot { transition: none; } }
.content-region,
.content-shell {
  position: relative;
  /* 内容区自成一个层叠上下文，内部那些大 z-index 只在本区内部比较，
     越不过侧边栏 hover 展开的浮层（.sidebar.floating z-index 50）。 */
  z-index: 1;
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
/* WorkspaceContent renders the actual content shell; it must fill the slot
   left between the sidebar and the viewport. */
.content-region > :deep(*) {
  flex: 1 1 auto;
  min-height: 0;
}
.unavailable-body,
.loading-body {
  align-items: stretch;
}
.workspace-alert {
  position: relative;
  margin: 12px auto 0;
  width: min(560px, calc(100% - 48px));
  padding: 10px 14px;
  border: 1px solid var(--nw-border-warning, rgba(245, 158, 11, 0.5));
  border-radius: var(--nw-radius);
  background: var(--nw-bg-warning-panel, rgba(245, 158, 11, 0.12));
  color: var(--nw-text-primary, #1f2329);
  font-size: calc(13px * var(--nw-ui-scale, 1));
}
.unavailable-shell {
  justify-content: flex-start;
}
.loading-shell {
  align-items: center;
  justify-content: center;
  color: var(--nw-text-tertiary, #8a94a6);
  font-size: calc(14px * var(--nw-ui-scale, 1));
}
.workspace-empty {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  text-align: center;
  color: var(--nw-text-secondary, #5a6470);
}
.workspace-empty h2 {
  margin: 0;
  font-size: calc(20px * var(--nw-ui-scale, 1));
  font-weight: 700;
  color: var(--nw-text-primary, #1f2329);
}
.workspace-empty p {
  margin: 0;
  font-size: calc(13px * var(--nw-ui-scale, 1));
  line-height: 1.7;
}
</style>
