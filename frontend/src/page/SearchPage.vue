<template>
  <main class="search-window" :aria-label="t('nav.search')">
    <div class="search-header nw-field">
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
        @keydown.enter="onInputEnter"
        @keydown.down="onInputDown"
      />
      <n-button
        v-if="query"
        text
        class="search-clear"
        :aria-label="t('nav.clearSearch')"
        data-tooltip
        @click="onClear"
      >
        <template #icon><n-icon :size="14" :component="CloseCircleOutline" /></template>
      </n-button>
    </div>
    <p v-if="notice" class="search-notice" role="status">{{ notice }}</p>
    <div class="search-body" :aria-busy="loading">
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
          class="search-row nw-tab"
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
  </main>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { CloseCircleOutline, SearchOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { ensureAppSettings, refreshAppSettings } from '@/composables/useAppSettings.js'
import { useWindowChannel } from '@/composables/useAppWindows.js'
import { LearningStore } from '@/lib/storage/learning-store.js'
import { highlightMatches } from '@/utils/HighlightMatch.js'
import { formatDate } from '@/utils/DateTime.js'

// This window only queries the store. Restoring a second reader would stop unfinished answers.
const store = new LearningStore()
const KIND_LABELS = { pdf: 'PDF', pptx: 'PPT', docx: 'Word', md: 'Markdown' }
const inputRef = ref(null)
const listRef = ref(null)
const query = ref('')
const trimmedQuery = computed(() => query.value.trim())
const rows = ref([])
const loading = ref(true)
const error = ref('')
const notice = ref('')
let debounceTimer
let sequence = 0
let selectedId = ''

const postWindow = useWindowChannel(async data => {
  if (data.type === 'saved') {
    const failure = await refreshAppSettings()
    if (failure) notice.value = failure
  } else if (data.type === 'focus-search') {
    inputRef.value?.focus()
  } else if (data.type === 'sessions-changed') {
    scheduleSearch(0)
  } else if (data.type === 'reader-busy') {
    notice.value = t('nav.readerBusy')
  } else if (data.type === 'session-picked' && data.id === selectedId) {
    window.opener?.focus()
    window.close()
  }
})

// Invalidate old requests immediately, including the interval before the next debounced search.
function scheduleSearch(delay) {
  clearTimeout(debounceTimer)
  const current = ++sequence
  const q = trimmedQuery.value
  loading.value = true
  notice.value = ''
  error.value = ''
  debounceTimer = setTimeout(async () => {
    try {
      const found = await store.search(q)
      if (current === sequence) rows.value = found
    } catch {
      if (current === sequence) error.value = t(q ? 'nav.searchFailed' : 'nav.loadFailed')
    } finally {
      if (current === sequence) loading.value = false
    }
  }, delay)
}
watch(trimmedQuery, q => scheduleSearch(q ? 200 : 0))

function onEscape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  window.close()
}
onMounted(() => {
  window.addEventListener('keydown', onEscape)
  void ensureAppSettings()
  inputRef.value?.focus()
  scheduleSearch(0)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onEscape)
  clearTimeout(debounceTimer)
  sequence++
})

function onInputDown(event) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  focusRow(0)
}
function onInputEnter(event) {
  if (event.isComposing || event.keyCode === 229 || event.repeat) return
  if (rows.value.length && !loading.value && !error.value) onPick(rows.value[0])
}
function focusRow(index) {
  listRef.value?.querySelectorAll('.search-row')[index]?.focus()
}

function onClear() {
  query.value = ''
  nextTick(() => inputRef.value?.focus())
}

function onPick(row) {
  selectedId = row.id
  postWindow({ type: 'pick-session', id: row.id })
}

function formatTimestamp(value) {
  const label = formatDate(value, { format: 'iso', placeholder: '' })
  if (!label) return ''
  const today = formatDate(Date.now(), { format: 'iso' })
  return label.slice(0, 4) === today.slice(0, 4) ? label.slice(5) : label
}
</script>

<style scoped>
.search-window {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--nw-glass-bg);
  backdrop-filter: var(--nw-glass-filter);
}
.search-header {
  flex: none;
  margin: 14px 16px 6px;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0 10px;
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
  font-size: calc(15px * var(--nw-ui-scale, 1));
  color: var(--nw-text-primary, #1f2329);
  min-width: 0;
}
.search-input::placeholder { color: var(--nw-text-tertiary, #8a94a6); }
.search-clear { flex: 0 0 auto; color: var(--nw-text-tertiary, #8a94a6); }

.search-notice {
  margin: 4px 16px;
  color: var(--nw-warning);
  font-size: calc(13px * var(--nw-ui-scale, 1));
}
.search-body {
  padding: 8px 0 12px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  box-sizing: border-box;
}
.search-state {
  display: grid;
  place-content: center;
  text-align: center;
  height: 100%;
  padding: 18px 22px;
  font-size: calc(13px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
  box-sizing: border-box;
}
.search-state.error { color: var(--nw-callout-danger-border, #dc2626); }

.search-list {
  list-style: none;
  margin: 0;
  padding: 0 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.search-row {
  padding: 10px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.search-row:focus-visible { background: var(--nw-bg-hover); }
.search-row-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.search-row-title {
  flex: 1 1 auto;
  font-size: calc(14px * var(--nw-ui-scale, 1));
  font-weight: 500;
  color: var(--nw-text-primary, #1f2329);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.search-row-meta {
  flex: 0 0 auto;
  font-size: calc(12px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
  font-variant-numeric: tabular-nums;
}
.search-row-snippet {
  margin-top: 4px;
  font-size: calc(12.5px * var(--nw-ui-scale, 1));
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
  font-size: calc(11px * var(--nw-ui-scale, 1));
  padding: 2px 7px;
  border-radius: var(--nw-radius);
  background: var(--nw-bg-info-panel, #f0f2f5);
  color: var(--nw-text-secondary, #5a6470);
}
.search-row-tag.tag-pdf { background: var(--nw-callout-danger-bg, #fef2f2); color: var(--nw-danger, #dc2626); }
.search-row-tag.tag-pptx { background: var(--nw-callout-warning-bg, #fff7ed); color: var(--nw-warning, #b45309); }
.search-row-tag.tag-docx { background: var(--nw-canvas-tag-svg-bg, #eaf1ff); color: var(--nw-canvas-tag-svg-fg, #2f6bff); }
.search-row-count {
  font-size: calc(11px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
}
</style>
