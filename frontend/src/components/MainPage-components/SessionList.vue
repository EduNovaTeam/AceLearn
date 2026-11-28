<!--
  SessionList.vue
  ---------------
  Renders the learning sessions from the
  SessionCoordinator snapshot. Click emits `select(session)` (the page routes to
  /read/<id>). Each row shows a three-dot "more" button on hover; the dropdown
  holds 「修改名称」 (inline rename: Enter / blur saves, Esc cancels) and the
  two-step delete (「删除会话」 turns into 「确认删除」 in the danger colour,
  a second click deletes).
-->
<template>
  <div class="session-list">
    <div
      v-for="s in sessions"
      :key="s.id"
      class="row"
      :class="{ active: activeSessionId === s.id, disabled }"
      data-testid="session-row"
      @click="onClick(s)"
    >
      <!-- Title or inline rename input -->
      <template v-if="editingId === s.id">
        <n-input
          ref="renameInput"
          v-model:value="editingTitle"
          size="tiny"
          class="rename-input"
          :maxlength="TITLE_MAX"
          :input-props="{ 'aria-label': t('session.titleAria') }"
          @keydown.enter.prevent="commitRename(s.id)"
          @keydown.escape.prevent="cancelRename"
          @blur="commitRename(s.id)"
          @click.stop
        />
      </template>
      <template v-else>
        <span class="title">{{ displayTitle(s) || t('nav.sessionNumber', { id: s.id }) }}</span>
      </template>

      <!-- Three-dot more button (visible on row hover) -->
      <n-dropdown
        trigger="manual"
        :show="openMenuId === s.id"
        :options="menuOptions"
        placement="bottom-start"
        :show-arrow="false"
        @select="(key) => onMenuSelect(key, s)"
        @clickoutside="onMenuClickOutside"
      >
        <n-button
          quaternary
          size="tiny"
          class="more-btn"
          :aria-label="t('nav.sessionActions')"
          :class="{ 'always-show': openMenuId === s.id }"
          :disabled="disabled"
          @click.stop="toggleMenu(s.id)"
        >
          <template #icon><n-icon :size="16" :component="EllipsisHorizontalOutline" /></template>
        </n-button>
      </n-dropdown>
    </div>

    <div v-if="!sessions.length" class="empty-hint">{{ emptyHint || t('nav.noSessions') }}</div>
  </div>
</template>

<script setup>
import { t } from '@/i18n/Index.js'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NDropdown, NIcon, NInput } from 'naive-ui'
import { EllipsisHorizontalOutline } from '@vicons/ionicons5'

const props = defineProps({
  sessions: { type: Array, default: () => [] },
  activeSessionId: { type: [Number, String, null], default: null },
  disabled: { type: Boolean, default: false },
  emptyHint: { type: String, default: '' },
})
const emit = defineEmits(['select', 'delete', 'rename', 'menu-change'])

const TITLE_MAX = 80
const openMenuId = ref(null)
const editingId = ref(null)
const editingTitle = ref('')
const renameInput = ref(null)
// 删除需二次确认：首次点「删除会话」变为「确认删除」（警示色），
// 再点一次才真的删。菜单关闭或切到别的行时重置。
const pendingDeleteId = ref(null)

// 三点菜单由 n-dropdown 挂到 body 上：指针移进菜单就离开了侧边栏，SideBar 的
// mouseleave 会把 hover 展开态收回去（菜单还开着，侧边栏却塌回 64px）。
// 把开合状态报给 SideBar，由它在菜单存续期间忽略 mouseleave；行内重命名同样要保持
// 展开，否则输入框随侧栏收起而不可见。
const holdsSidebar = computed(() => openMenuId.value !== null || editingId.value !== null)
watch(holdsSidebar, (held) => emit('menu-change', held))

const menuOptions = computed(() => [
  { label: t('nav.renameSession'), key: 'rename' },
  pendingDeleteId.value !== null
    ? {
        label: t('nav.confirmDelete'),
        // 与首次点击用不同 key：同一 key 连续两次 select 未必都触发
        key: 'delete-confirm',
        // 警示色走主题 token，不硬编码
        props: { style: 'color: var(--nw-danger);' },
      }
    : { label: t('nav.deleteSession'), key: 'delete' },
])

function displayTitle(session) {
  return String(session?.title || '')
}

function onClick(session) {
  if (props.disabled || editingId.value !== null) return
  emit('select', session)
}

function onMenuClickOutside() {
  openMenuId.value = null
  pendingDeleteId.value = null
}

function toggleMenu(id) {
  if (props.disabled) return
  openMenuId.value = openMenuId.value === id ? null : id
  // 换行或关闭菜单都撤销待确认状态，避免「在 A 行点了删除、到 B 行直接生效」
  pendingDeleteId.value = null
}

async function onMenuSelect(key, session) {
  // 'delete' 只是进入待确认，不关菜单；其余（含 delete-confirm）自行处理
  if (key !== 'delete') openMenuId.value = null
  if (key === 'rename') {
    pendingDeleteId.value = null
    editingId.value = session.id
    editingTitle.value = displayTitle(session) || t('nav.sessionNumber', { id: session.id })
    await nextTick()
    // renameInput is an array when inside v-for
    const input = Array.isArray(renameInput.value) ? renameInput.value[0] : renameInput.value
    input?.focus()
    input?.select()
  } else if (key === 'delete') {
    // 第一次：进入待确认，菜单保持打开
    pendingDeleteId.value = session.id
    openMenuId.value = session.id
  } else if (key === 'delete-confirm') {
    pendingDeleteId.value = null
    emit('delete', session.id)
  }
}

function commitRename(id) {
  if (editingId.value !== id) return
  const title = editingTitle.value.trim()
  editingId.value = null
  if (!title) return
  const session = props.sessions.find((s) => s.id === id)
  if (session && session.title !== title) emit('rename', id, title.slice(0, TITLE_MAX))
}

function cancelRename() {
  editingId.value = null
}

defineExpose({ menuOptions, onMenuSelect, commitRename, cancelRename })

onBeforeUnmount(() => {
  // 卸载时菜单随组件一起销毁，别让 SideBar 一直以为菜单还开着。
  if (holdsSidebar.value) emit('menu-change', false)
})
</script>

<style scoped>
.session-list { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; }

.row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  text-align: left;
  background: transparent;
  border: none;
  padding: 6px 8px 6px 12px;
  border-radius: 6px;
  font-size: 13px;
  color: var(--nw-text-primary, #1f2329);
  cursor: pointer;
  min-height: 34px;
}
.row:hover { background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06)); }
.row.active {
  background: var(--nw-glass-active-bg, rgba(47, 107, 255, 0.12));
  color: var(--nw-primary, #2F6BFF);
}
.row.active:hover {
  background: var(--nw-glass-active-bg-hover, rgba(47, 107, 255, 0.18));
}
.row.disabled { cursor: not-allowed; opacity: 0.6; }
.row.disabled:hover { background: transparent; }

.title {
  flex: 1 1 0;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rename-input {
  flex: 1 1 0;
  min-width: 0;
  --n-border: 1px solid var(--nw-primary, #2F6BFF) !important;
  --n-border-radius: 4px !important;
  font-size: 13px;
}

.more-btn {
  flex: 0 0 22px;
  width: 22px;
  height: 22px;
  padding: 0;
  color: var(--nw-text-secondary, #5A6470);
  border-radius: 4px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 100ms ease;
}
.row:hover .more-btn,
.more-btn.always-show {
  opacity: 1;
  pointer-events: auto;
}

.empty-hint { padding: 6px 12px; font-size: 12px; color: var(--nw-text-tertiary, #8a94a6); }
</style>
