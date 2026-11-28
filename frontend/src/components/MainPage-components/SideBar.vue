<template>
  <aside
    class="sidebar glass-surface"
    :class="[expanded ? 'expanded' : 'collapsed', { pinned, floating: expanded && !pinned }]"
    :aria-label="t('nav.sidebarAria')"
    @mouseenter="onEnter"
    @mouseleave="onLeave"
  >
    <!-- Top: Logo row (always rendered with same skeleton) -->
    <div class="row logo-row">
      <button
        class="icon-slot logo-btn"
        type="button"
        :aria-label="t('nav.pinSidebar')"
        @click="onLogoClick"
      >
        <img src="/logo.svg" :alt="t('common.appName')" />
      </button>
      <span class="label brand-label">{{ t('common.appName') }}</span>
      <button
        class="trailing-btn collapse-btn"
        :aria-label="t('nav.collapseSidebar')"
        :class="{ visible: pinned }"
        @click="onCollapseClick"
        tabindex="-1"
      >
        <n-icon :size="18" :component="ChevronBackOutline" />
      </button>
    </div>

    <!-- New session -->
    <button
      class="row action-row"
      type="button"
      :aria-label="t('nav.newSession')"
      :aria-disabled="disabled ? 'true' : undefined"
      @click="onNewChat"
    >
      <span class="icon-slot">
        <n-icon :size="20" :component="AddOutline" />
      </span>
      <span class="label">{{ t('nav.newSession') }}</span>
    </button>

    <!-- Search sessions -->
    <button
      class="row action-row"
      type="button"
      :aria-label="t('nav.search')"
      data-testid="sidebar-search"
      @click="emit('search-chat')"
    >
      <span class="icon-slot">
        <n-icon :size="20" :component="SearchOutline" />
      </span>
      <span class="label">{{ t('nav.search') }}</span>
    </button>

    <div class="nav-divider" role="separator" />

    <!-- Recent sessions: visible only in collapsed state; pins the sidebar -->
    <button class="row action-row recent-only" type="button" @click="onLogoClick">
      <span class="icon-slot">
        <n-icon :size="20" :component="TimeOutline" />
      </span>
      <span class="label">{{ t('nav.recentSessions') }}</span>
    </button>

    <!-- History collapsible: visible only in expanded state -->
    <div class="groups groups-only">
      <n-collapse
        :default-expanded-names="['history']"
        arrow-placement="right"
      >
        <n-collapse-item :title="t('nav.history')" name="history">
          <SessionList
            :sessions="sessions"
            :active-session-id="activeSessionId"
            :disabled="disabled"
            :empty-hint="t('nav.noSessions')"
            @select="(session) => emit('select-session', session)"
            @rename="(id, title) => emit('rename-session', id, title)"
            @delete="(id) => emit('delete-session', id)"
            @menu-change="onSessionMenuChange"
          />
        </n-collapse-item>
      </n-collapse>
    </div>

    <div class="spacer" />

    <!-- Bottom: settings entry (single-user app; no account menu) -->
    <button
      class="row action-row settings-row"
      type="button"
      :aria-label="t('nav.settings')"
      data-testid="sidebar-settings"
      @click="emit('open-settings')"
    >
      <span class="icon-slot">
        <n-icon :size="20" :component="SettingsOutline" />
      </span>
      <span class="label">{{ t('nav.settings') }}</span>
    </button>
  </aside>
</template>

<script setup>
import { t } from '@/i18n/Index.js'
import { computed, ref } from 'vue'
import { NCollapse, NCollapseItem, NIcon } from 'naive-ui'
import {
  AddOutline,
  SearchOutline,
  SettingsOutline,
  TimeOutline,
  ChevronBackOutline,
} from '@vicons/ionicons5'
import SessionList from './SessionList.vue'

const props = defineProps({
  pinned: { type: Boolean, default: false },
  hovered: { type: Boolean, default: false },
  sessions: { type: Array, default: () => [] },
  activeSessionId: { type: [Number, String, null], default: null },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits([
  'update:pinned', 'update:hovered', 'new-chat', 'search-chat', 'open-settings', 'select-session', 'rename-session', 'delete-session',
])

const expanded = computed(() => props.pinned || props.hovered)
// The row dropdown teleports to <body>: moving the pointer into the menu
// leaves the sidebar, so `mouseleave` would collapse it while the menu is
// still open. Ignore `mouseleave` until the menu closes, then decide by the
// pointer's real position.
const menuOpen = ref(false)
const pointerInside = ref(false)

function onEnter() {
  pointerInside.value = true
  if (!props.pinned) emit('update:hovered', true)
}
function onLeave() {
  pointerInside.value = false
  if (!props.pinned && !menuOpen.value) emit('update:hovered', false)
}
function onSessionMenuChange(open) {
  menuOpen.value = open
  if (!open && !pointerInside.value && !props.pinned) emit('update:hovered', false)
}
function onLogoClick() {
  emit('update:pinned', true)
  emit('update:hovered', false)
}
function onCollapseClick() {
  emit('update:pinned', false)
  emit('update:hovered', false)
}
function onNewChat() {
  if (props.disabled) return
  emit('new-chat')
}

defineExpose({ onSessionMenuChange })
</script>

<style scoped>
.sidebar {
  height: 100%;
  min-height: 0;
  background: var(--nw-bg-base, #FFFFFF);
  border-right: 1px solid var(--nw-border, #E5E7EB);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: width 200ms ease;
}
.sidebar.collapsed { width: 64px; }
.sidebar.expanded { width: 240px; }
.sidebar.floating {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 50;
  box-shadow: 4px 0 16px rgba(0, 0, 0, 0.08);
  /* Floating (hover-expanded, not pinned) overlays chat content → use the
     shared glass tokens so text behind the sidebar refracts softly. The
     pinned / collapsed states keep their solid white above to avoid making
     the layout-anchored sidebar feel "see-through". */
  background: var(--nw-glass-bg, rgba(255, 255, 255, 0.62));
  -webkit-backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  border-right-color: var(--nw-glass-border, rgba(255, 255, 255, 0.72));
}

/* Unified row skeleton: identical padding/gap in both states. */
.row {
  display: flex;
  align-items: center;
  height: 48px;
  padding: 0 12px;
  gap: 12px;
  width: 100%;
  flex: 0 0 auto;
}

.logo-row {
  height: 56px;
}

/* Action rows are <button>; reset native styles. */
button.row {
  background: transparent;
  border: none;
  cursor: pointer;
  color: var(--nw-text-primary, #1F2329);
  font-size: 14px;
  text-align: left;
}
button.row:hover { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06)); }
button.row[aria-disabled='true'] { cursor: not-allowed; opacity: 0.6; }
button.row[aria-disabled='true']:hover { background: transparent; }
.nav-divider {
  flex: 0 0 1px;
  height: 1px;
  margin: 6px 12px;
  background: var(--nw-border, #E5E7EB);
}

/* Fixed 40x40 icon slot, identical position across states (x = 12px from sidebar edge,
   icon center = 32px). */
.icon-slot {
  flex: 0 0 40px;
  width: 40px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--nw-text-primary, #1F2329);
  border-radius: 8px;
  padding: 0;
  border: none;
  background: transparent;
}
.logo-btn { cursor: pointer; }
.logo-btn:hover { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06)); }
.logo-btn img {
  width: 40px;
  height: 40px;
  object-fit: contain;
  border-radius: 8px;
  display: block;
}

/* The sidebar root has class="sidebar glass-surface", which makes the
   global rule in App.vue
     `.glass-surface :is(button, a, [role="button"], .row, .tab, .step-chip):hover
        { background-color: var(--nw-glass-hover-bg) }`
   fire on the logo row (it has class="row"). The logo row should NOT
   highlight as a whole on hover — only the inner `.logo-btn` (icon)
   and `.trailing-btn` (collapse button) own their hover surfaces. */
.sidebar .logo-row:hover {
  background-color: transparent;
}

/* Label fades in when expanded; never toggled via v-if to keep layout stable. */
.label {
  flex: 1 1 0;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0;
  pointer-events: none;
  transition: opacity 150ms ease 80ms;
  font-size: 14px;
  color: var(--nw-text-primary, #1F2329);
}
.brand-label {
  font-size: 16px;
  font-weight: 600;
}
.sidebar.expanded .label {
  opacity: 1;
  pointer-events: auto;
}

/* Trailing collapse button always rendered, only visible when pinned. */
.trailing-btn {
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--nw-text-secondary, #5A6470);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  pointer-events: none;
  transition: opacity 150ms ease;
}
.trailing-btn.visible {
  opacity: 1;
  pointer-events: auto;
}
.trailing-btn:hover { background: var(--nw-glass-hover-bg-strong, rgba(15, 23, 42, 0.10)); }

/* Recent vs collapsibles: swap via CSS display, not v-if, to avoid affecting
   stable rows above. */
.sidebar.expanded .recent-only { display: none; }
.sidebar.collapsed .groups-only { display: none; }

.groups {
  flex: 1 1 0;
  overflow-y: auto;
  padding: 4px 8px 0 8px;
  min-height: 0;
}

/* 「历史会话」表头文字也整体右移一点点；只调整标题文字区域，
   不改变折叠项的点击区域、分隔线或内容区几何。 */
.groups :deep(.n-collapse-item__header-main) {
  padding-left: 4px;
}

/* 折叠时 groups 隐藏、无元素撑满剩余空间，spacer 撑开把设置入口推到侧边栏底部；
   展开时 groups 已 flex:1 占满，spacer 归零。 */
.spacer { flex: 1 1 0; }
.sidebar.expanded .spacer { flex: 0 0 auto; }

/* Bottom settings entry keeps the row skeleton but owns the top border. */
.settings-row {
  height: 64px;
  border-top: 1px solid var(--nw-border, #E5E7EB);
}
</style>
