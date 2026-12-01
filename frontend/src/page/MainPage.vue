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

    <div v-else-if="!coordinator" class="main-page-body loading-body">
      <div class="content-shell loading-shell" role="status">{{ t('common.loading') }}</div>
    </div>

    <div v-else class="main-page-body">
      <!-- Sidebar: collapsed=64px, pinned=240px; hover-expanded uses collapsed slot
           so the floating sidebar overlays the rest. -->
      <div class="sidebar-slot" data-testid="sidebar-slot" :style="sidebarSlotStyle">
        <SideBar
          :pinned="Boolean(app?.sidebarPinned)"
          :hovered="hovered"
          :sessions="app?.sessions || []"
          :active-session-id="app?.activeSessionId ?? null"
          :disabled="sidebarDisabled"
          @update:pinned="onPin"
          @update:hovered="hovered = $event"
          @new-chat="onNewSession"
          @search-chat="searchOpen = true"
          @open-settings="settingsOpen = true"
          @select-session="onSelectSession"
          @rename-session="onRenameSession"
          @delete-session="onDeleteSession"
        />
      </div>

      <div class="content-region">
        <WorkspaceContent :coordinator="coordinator" :app="app" @opened="openSession" />
      </div>
    </div>

    <!-- Sidebar session search modal; picking a row routes like a sidebar click. -->
    <SearchSessionsModal
      v-if="coordinator"
      v-model:show="searchOpen"
      :coordinator="coordinator"
      @select="onSelectSession"
    />
    <UserSettingsModal v-model:show="settingsOpen" />
  </main>
</template>

<script setup>
import { t } from '@/i18n/Index.js'
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import SideBar from '@/components/MainPage-components/SideBar.vue'
import UserSettingsModal from '@/components/MainPage-components/UserSettingsModal.vue'
import SearchSessionsModal from '@/components/MainPage-components/SearchSessionsModal.vue'
import WorkspaceContent from '@/components/Workspace/WorkspaceContent.vue'
import { useExternalStore } from '@/composables/useExternalStore.js'
import { ensureAppSettings, useAppSettings } from '@/composables/useAppSettings.js'
import { readingSettings } from '@/lib/learning/reading-settings.js'
import { createSessionCoordinator } from '@/lib/pdf/session.js'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const { loadError, loading, settings: appSettings } = useAppSettings()
const unavailable = computed(() => !loading.value && Boolean(loadError.value))

// The coordinator (and its learning store) only exists once the server has
// answered /api/settings; an unreachable server keeps the unavailable state.
// It must stay a plain object: a deep ref would proxy the pdf.js documents it
// holds, and their private fields throw through a Proxy.
const coordinator = shallowRef(null)
const app = useExternalStore(coordinator)

const hovered = ref(false)
const settingsOpen = ref(false)
const searchOpen = ref(false)

const sidebarDisabled = computed(() => !app.value || !app.value.ready || Boolean(app.value.busy))
const sidebarSlotStyle = computed(() => ({
  width: app.value?.sidebarPinned ? '240px' : '64px',
  flex: `0 0 ${app.value?.sidebarPinned ? '240px' : '64px'}`,
  position: 'relative',
}))

function onPin(value) {
  coordinator.value?.setPinned(Boolean(value))
}

// 「新建会话」= 回到默认页（上传课件）；会话只在上传课件后创建。
function onNewSession() {
  if (route.name !== 'main') router.push('/')
}

function openSession(sessionId) {
  if (sessionId && routeSessionId.value !== sessionId) router.push(`/read/${sessionId}`)
}

function onSelectSession(session) {
  openSession(session.id)
}

async function onRenameSession(sessionId, title) {
  await coordinator.value?.rename(sessionId, title)
  if (app.value?.error) message.error(app.value.error)
}

async function onDeleteSession(sessionId) {
  const wasOpen = await coordinator.value?.remove(sessionId)
  if (app.value?.error) message.error(app.value.error)
  else if (wasOpen) router.replace('/')
}

// The route is the only session source: `/` opens nothing, `/read/<id>` opens
// that session, and a session that cannot be opened returns to the default page.
const routeSessionId = computed(() => (route.name === 'read' ? String(route.params.sessionId) : null))
async function syncRoute() {
  if (!coordinator.value) return
  const target = routeSessionId.value
  const opened = await coordinator.value.open(target)
  if (!opened && target && routeSessionId.value === target) {
    message.error(app.value?.error || t('workbench.sessionMissing'))
    router.replace('/')
  }
}
watch(routeSessionId, () => { void syncRoute() })

defineExpose({ onPin, syncRoute })

onMounted(async () => {
  await ensureAppSettings()
  if (unavailable.value) return
  coordinator.value = markRaw(createSessionCoordinator())
  await nextTick()
  await coordinator.value.restore?.()
  // 「启动时恢复上次的会话」: the app starts on `/`; go back to the session it was closed on (if it still exists).
  const last = app.value?.lastSessionId
  if (readingSettings(appSettings.value).restoreLastSession && route.name === 'main' && last
    && app.value.sessions.some(session => session.id === last)) {
    await router.replace(`/read/${last}`)
  }
  await syncRoute()
})

onBeforeUnmount(() => {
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
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
.sidebar-slot {
  height: 100%;
  transition: width 200ms ease, flex-basis 200ms ease;
}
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
  border-radius: 8px;
  background: var(--nw-bg-warning-panel, rgba(245, 158, 11, 0.12));
  color: var(--nw-text-primary, #1f2329);
  font-size: 13px;
}
.unavailable-shell {
  justify-content: flex-start;
}
.loading-shell {
  align-items: center;
  justify-content: center;
  color: var(--nw-text-tertiary, #8a94a6);
  font-size: 14px;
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
  font-size: 20px;
  font-weight: 700;
  color: var(--nw-text-primary, #1f2329);
}
.workspace-empty p {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
}
</style>
