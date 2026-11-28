<!--
  SearchSessionsModal.vue
  -----------------------
  Sidebar 「搜索聊天」 modal:
    - top input row (auto-focus on open),
    - empty query lists the latest sessions,
    - typing debounces 200ms, then matches session titles, courseware file
      names and message text, highlighting the match via HighlightMatch.js.
  Sessions live on the server (SQLite), so SessionCoordinator.search()
  calls GET /api/learning/sessions/search.

  Emits:
    update:show — v-model:show on the parent.
    select(row) — the parent routes to /read/<id>.
-->
<template>
  <AppModal
    :show="show"
    width="min(640px, 92vw)"
    max-height="560px"
    :show-close="true"
    body-padding="0"
    @update:show="(v) => emit('update:show', v)"
  >
    <template #header>
      <div class="search-header">
        <span class="search-icon" aria-hidden="true">
          <n-icon :size="16" :component="SearchOutline" />
        </span>
        <input
          ref="inputRef"
          v-model="query"
          class="search-input"
          type="text"
          :placeholder="t('nav.searchPlaceholder')"
          :aria-label="t('nav.search')"
          autocomplete="off"
          spellcheck="false"
          data-testid="session-search-input"
          @keydown.escape.prevent="emit('update:show', false)"
          @keydown.down.prevent="focusRow(0)"
        />
        <n-button
          v-if="query"
          text
          class="search-clear"
          :aria-label="t('nav.clearSearch')"
          @click="onClear"
        >
          <template #icon><n-icon :size="14" :component="CloseCircleOutline" /></template>
        </n-button>
      </div>
    </template>

    <div class="search-body">
      <div v-if="loading" class="search-state">
        {{ trimmedQuery ? t('nav.searching') : t('nav.loading') }}
      </div>
      <div v-else-if="error" class="search-state error">{{ error }}</div>
      <div v-else-if="rows.length === 0" class="search-state empty">
        {{ trimmedQuery ? t('nav.noMatches') : t('nav.noChatHistory') }}
      </div>
      <ul v-else ref="listRef" class="search-list">
        <li
          v-for="(row, index) in rows"
          :key="row.id"
          class="search-row"
          tabindex="0"
          data-testid="session-search-result"
          @click="onPick(row)"
          @keydown.enter.prevent="onPick(row)"
          @keydown.down.prevent="focusRow(index + 1)"
          @keydown.up.prevent="index ? focusRow(index - 1) : inputRef?.focus()"
        >
          <div class="search-row-head">
            <span class="search-row-title" v-html="highlightMatches(row.title, trimmedQuery)" />
            <span class="search-row-meta">{{ formatTimestamp(row.updatedAt) }}</span>
          </div>
          <div
            v-if="row.snippet"
            class="search-row-snippet"
            v-html="highlightMatches(row.snippet, trimmedQuery)"
          />
          <div class="search-row-foot">
            <span class="search-row-tag" :class="`tag-${row.fileType}`">{{ KIND_LABELS[row.fileType] ?? 'PDF' }}</span>
            <span class="search-row-count">{{ t('nav.messageCount', { count: row.messageCount }) }}</span>
          </div>
        </li>
      </ul>
    </div>
  </AppModal>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { CloseCircleOutline, SearchOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import AppModal from '@/components/AppModal.vue'
import { highlightMatches } from '@/utils/HighlightMatch.js'
import { formatDate } from '@/utils/DateTime.js'

const KIND_LABELS = { pdf: 'PDF', pptx: 'PPT', docx: 'Word' }

const props = defineProps({
  show: { type: Boolean, default: false },
  coordinator: { type: Object, required: true },
})
const emit = defineEmits(['update:show', 'select'])

const inputRef = ref(null)
const listRef = ref(null)
const query = ref('')
const trimmedQuery = computed(() => query.value.trim())
const rows = ref([])
const loading = ref(false)
const error = ref('')

let debounceTimer = null
let sequence = 0

function clearDebounce() {
  clearTimeout(debounceTimer)
  debounceTimer = null
}

async function run(q) {
  const current = ++sequence
  loading.value = true
  error.value = ''
  try {
    const found = await props.coordinator.search(q)
    if (current === sequence) rows.value = found
  } catch {
    if (current === sequence) {
      rows.value = []
      error.value = q ? t('nav.searchFailed') : t('nav.loadFailed')
    }
  } finally {
    if (current === sequence) loading.value = false
  }
}

watch(trimmedQuery, (q) => {
  clearDebounce()
  debounceTimer = setTimeout(() => run(q), q ? 200 : 0)
})

watch(() => props.show, (open) => {
  clearDebounce()
  if (!open) {
    sequence += 1 // drop any search still in flight
    return
  }
  query.value = ''
  rows.value = []
  void run('')
  nextTick(() => inputRef.value?.focus())
})

onBeforeUnmount(clearDebounce)

function focusRow(index) {
  listRef.value?.querySelectorAll('.search-row')[index]?.focus()
}

function onClear() {
  query.value = ''
  nextTick(() => inputRef.value?.focus())
}

function onPick(row) {
  emit('select', row)
  emit('update:show', false)
}

function formatTimestamp(value) {
  const label = formatDate(value, { format: 'iso', placeholder: '' })
  if (!label) return ''
  const today = formatDate(Date.now(), { format: 'iso' })
  return label.slice(0, 4) === today.slice(0, 4) ? label.slice(5) : label
}
</script>

<style scoped>
.search-header {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
}
.search-icon {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  color: var(--nw-text-tertiary, #8a94a6);
}
.search-input {
  flex: 1 1 auto;
  height: 36px;
  border: none;
  outline: none;
  background: transparent;
  font: inherit;
  font-size: 15px;
  color: var(--nw-text-primary, #1f2329);
  min-width: 0;
}
.search-input::placeholder { color: var(--nw-text-tertiary, #8a94a6); }
.search-clear { flex: 0 0 auto; color: var(--nw-text-tertiary, #8a94a6); }

/* Fixed-size body so the popup keeps a stable footprint while typing. */
.search-body {
  padding: 8px 0 12px;
  height: 420px;
  max-height: 420px;
  overflow-y: auto;
  box-sizing: border-box;
}
.search-state {
  display: grid;
  place-content: center;
  text-align: center;
  height: 100%;
  padding: 18px 22px;
  font-size: 13px;
  color: var(--nw-text-tertiary, #8a94a6);
  box-sizing: border-box;
}
.search-state.error { color: var(--nw-callout-danger-border, #dc2626); }

.search-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.search-row {
  padding: 10px 18px;
  cursor: pointer;
  border-left: 2px solid transparent;
  transition: background-color 120ms, border-color 120ms;
}
.search-row:hover,
.search-row:focus {
  outline: none;
  background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06));
  border-left-color: var(--nw-primary, #2f6bff);
}
.search-row-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.search-row-title {
  flex: 1 1 auto;
  font-size: 14px;
  font-weight: 500;
  color: var(--nw-text-primary, #1f2329);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.search-row-meta {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--nw-text-tertiary, #8a94a6);
  font-variant-numeric: tabular-nums;
}
.search-row-snippet {
  margin-top: 4px;
  font-size: 12.5px;
  color: var(--nw-text-secondary, #5a6470);
  line-height: 1.55;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.search-row-foot {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.search-row-tag {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--nw-bg-info-panel, #f0f2f5);
  color: var(--nw-text-secondary, #5a6470);
}
.search-row-tag.tag-pdf { background: var(--nw-callout-danger-bg, #fef2f2); color: var(--nw-danger, #dc2626); }
.search-row-tag.tag-pptx { background: var(--nw-callout-warning-bg, #fff7ed); color: var(--nw-warning, #b45309); }
.search-row-tag.tag-docx { background: var(--nw-canvas-tag-svg-bg, #eaf1ff); color: var(--nw-canvas-tag-svg-fg, #2f6bff); }
.search-row-count {
  font-size: 11px;
  color: var(--nw-text-tertiary, #8a94a6);
}
</style>
