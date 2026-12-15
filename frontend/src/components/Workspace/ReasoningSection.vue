<!--
  The model's thinking above a chat answer, in the quick-answer thinking-row style. While the answer has not started, a
  spinner and a live label: the running tool call when there is one (「搜索：牛顿第二定律」「读取第 3、4 页」), otherwise a
  rotating word with the reasoning length (「思考中 · 已推理 N 字」); afterwards 「思考过程」, or
  「思考过程 · N 次工具调用」. Collapsed by default; the chevron shows on hover and expands a timeline: the reasoning text
  with each tool call placed where it happened — its status, what it asked for, and for a web search the results
  (service mark, site, title linking to the page), like the search progress list of the main app.
-->
<template>
  <div v-if="reasoning.trim() || tools.length" class="reasoning" data-testid="message-reasoning">
    <div class="thinking-row">
      <n-spin v-if="active" :size="14" class="generation-spinner" aria-hidden="true" />
      <button
        type="button"
        class="thinking-toggle"
        data-testid="message-reasoning-toggle"
        :aria-expanded="open"
        :aria-label="open ? t('chat.collapseThinking') : t('chat.expandThinking')"
        @click="open = !open"
      >
        <span :key="labelKey" class="thinking-label reasoning-label">{{ label }}</span>
        <n-icon class="thinking-toggle-icon" :class="{ 'is-open': open }" :size="14" :component="ChevronForwardOutline" />
      </button>
    </div>
    <Transition name="thinking-expand">
      <div v-if="open" class="thinking-content-panel" data-testid="message-reasoning-content">
        <template v-for="(item, index) in timeline" :key="item.tool ? `tool-${item.tool.id}` : `text-${index}`">
          <pre v-if="!item.tool" class="thinking-content">{{ item.text }}</pre>
          <div v-else class="tool-call-entry" data-testid="tool-call" :data-tool="item.tool.name" :data-status="item.tool.status">
            <div class="tool-call-head">
              <n-icon :size="13" class="tool-call-icon" :component="toolIcon(item.tool.name)" />
              <span class="tool-call-name">{{ toolTitle(item.tool) }}</span>
              <span class="tool-call-status" :class="item.tool.status">{{ t(`chat.tool.status.${item.tool.status}`) }}</span>
            </div>
            <div v-if="item.tool.error" class="tool-call-error">{{ item.tool.error }}</div>
            <div v-if="item.tool.results?.length" class="tool-call-items">
              <a
                v-for="(result, resultIndex) in item.tool.results"
                :key="`${result.url}-${resultIndex}`"
                class="search-progress-item"
                data-testid="tool-call-result"
                :href="result.url"
                target="_blank"
                rel="noopener noreferrer nofollow"
                :data-tooltip="`${result.title}\n${result.url}`"
              >
                <span class="search-source-mark" aria-hidden="true">
                  <n-icon :size="13" :component="GlobeOutline" />
                </span>
                <span class="search-source-name">{{ result.site || hostOf(result.url) }}</span>
                <span class="search-result-name">{{ result.title }}</span>
              </a>
            </div>
            <p v-else-if="item.tool.status === 'done' && item.tool.name === 'web_search'" class="tool-call-empty">{{ t('chat.tool.noResults') }}</p>
          </div>
        </template>
      </div>
    </Transition>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { NIcon, NSpin } from 'naive-ui'
import {
  BookmarkOutline, ChevronForwardOutline, ConstructOutline, DocumentTextOutline, GlobeOutline, PersonCircleOutline,
} from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { usePageLabel } from '@/lib/learning/page-label.js'

/** Rotating words of the quick-answer thinking row: 思考中 / 分析中 / 整理中 / 推演中. */
const THINK_LABELS = ['chat.reasoningThinking', 'chat.thinking.analyzing', 'chat.thinking.organizing', 'chat.thinking.reasoning']
/** Tools with their own wording; any other tool reads as 「调用工具 name」. */
const KNOWN_TOOLS = new Set([
  'web_search', 'read_pages', 'memory_save', 'memory_recall', 'memory_update', 'memory_forget',
  'profile_remember', 'profile_recall', 'profile_forget',
])

const props = defineProps({
  reasoning: { type: String, default: '' },
  /** The answer's tool calls ({ id, name, status, after, query?, pages?, provider?, results?, error? }), in order. */
  tools: { type: Array, default: () => [] },
  /** The answer is still being generated and no answer text has arrived yet. */
  active: { type: Boolean, default: false },
})

const pageLabel = usePageLabel()
const open = ref(false)
const rotateIndex = ref(0)

/** What a tool call did, in one line: 「联网搜索：… · 博查」, 「读取第 3 页、第 4 页」, 「查找学习记忆：…」. */
function toolTitle(tool) {
  if (tool.name === 'read_pages') {
    const pages = (tool.pages ?? []).map(item => pageLabel(item.page)).join(t('chat.tool.listSeparator'))
    return pages ? t('chat.tool.read_pages', { pages }) : t('chat.tool.read_pagesNone')
  }
  if (!KNOWN_TOOLS.has(tool.name)) return t('chat.tool.other', { name: tool.name })
  const action = t(`chat.tool.${tool.name}`)
  const asked = tool.query ? t('chat.tool.withQuery', { action, query: tool.query }) : action
  // web_search names the service that answered (its settings id); its label comes from the 搜索 settings.
  return tool.name === 'web_search' && tool.provider
    ? t('chat.tool.withProvider', { action: asked, provider: t(`settings.search.provider.${tool.provider}`) })
    : asked
}

function toolIcon(name) {
  if (name === 'web_search') return GlobeOutline
  if (name === 'read_pages') return DocumentTextOutline
  if (name.startsWith('memory_')) return BookmarkOutline
  if (name.startsWith('profile_')) return PersonCircleOutline
  return ConstructOutline
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** The reasoning cut at each tool call's position, with the calls in between. */
const timeline = computed(() => {
  const items = []
  let from = 0
  for (const tool of props.tools) {
    const at = Math.max(from, Math.min(tool.after ?? 0, props.reasoning.length))
    const text = props.reasoning.slice(from, at)
    if (text.trim()) items.push({ text })
    items.push({ tool })
    from = at
  }
  const rest = props.reasoning.slice(from)
  if (rest.trim()) items.push({ text: rest })
  return items
})

/**
 * The tool call the live label shows: one still running, or the latest one as long as the model has not thought further
 * since it (a local page read returns at once, so its call stays visible until the model goes on).
 */
const currentTool = computed(() => {
  const running = props.tools.findLast(tool => tool.status === 'running')
  if (running) return running
  const last = props.tools.at(-1)
  return last && props.reasoning.length <= last.after ? last : null
})
const label = computed(() => {
  const tool = props.active ? currentTool.value : null
  if (tool) {
    const action = toolTitle(tool)
    if (tool.status === 'failed') return t('chat.tool.failedLabel', { action })
    return tool.status === 'done' && tool.results ? t('chat.tool.found', { action, count: tool.results.length }) : action
  }
  if (props.active) {
    return props.reasoning
      ? t('chat.reasoningProgress', { label: t(THINK_LABELS[rotateIndex.value]), count: props.reasoning.length })
      : t(THINK_LABELS[rotateIndex.value])
  }
  return props.tools.length ? t('chat.reasoningTools', { count: props.tools.length }) : t('chat.reasoningTitle')
})
// A new label (another tool or its result, or the next rotating word) wipes in; the reasoning count ticking up does not.
const labelKey = computed(() => {
  if (!props.active) return 'done'
  const tool = currentTool.value
  return tool ? `${tool.id}-${tool.status}` : `think-${rotateIndex.value}`
})

let rotation = null
function stopRotation() {
  if (rotation === null) return
  clearInterval(rotation)
  rotation = null
}
watch(() => props.active, (active) => {
  if (!active) {
    stopRotation()
    return
  }
  if (rotation === null) rotation = setInterval(() => { rotateIndex.value = (rotateIndex.value + 1) % THINK_LABELS.length }, 2500)
}, { immediate: true })
onBeforeUnmount(stopRotation)
</script>

<style scoped>
.thinking-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
/* The waiting row's label has a fixed width for its short rotating words; this one carries a count or a tool call. */
.reasoning-label {
  width: auto;
  flex: 0 1 auto;
  max-width: min(620px, 72vw);
}
.thinking-toggle-icon {
  flex: 0 0 auto;
  opacity: 0;
  transition: opacity 150ms ease, transform 200ms ease;
}
.thinking-toggle-icon.is-open { transform: rotate(90deg); }
.thinking-toggle:hover .thinking-toggle-icon,
.thinking-toggle:focus-visible .thinking-toggle-icon { opacity: 1; }
.thinking-toggle:focus-visible {
  outline: 2px solid var(--nw-primary);
  outline-offset: 3px;
  border-radius: var(--nw-radius, 8px);
}
.thinking-content-panel {
  margin: 6px 0 10px;
  padding: 0;
  max-height: 320px;
  overflow-y: auto;
}
.thinking-expand-enter-active,
.thinking-expand-leave-active {
  transition: max-height 0.28s ease, opacity 0.22s ease;
  overflow: hidden;
}
.thinking-expand-enter-from,
.thinking-expand-leave-to {
  max-height: 0;
  opacity: 0;
}
.thinking-expand-enter-to,
.thinking-expand-leave-from {
  max-height: 320px;
  opacity: 1;
}
.thinking-content {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--nw-font-mono, ui-monospace, 'SF Mono', Consolas, monospace);
  font-size: calc(12px * var(--nw-ui-scale, 1));
  line-height: 1.6;
  color: var(--nw-text-secondary);
}
/* Tool calls in the timeline (the main app's tool-call entries and search progress rows). */
.tool-call-entry { margin: 8px 0; }
.thinking-content + .tool-call-entry,
.tool-call-entry + .thinking-content { margin-top: 8px; }
.tool-call-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: calc(12px * var(--nw-ui-scale, 1));
  line-height: 1.5;
}
.tool-call-icon { flex: 0 0 auto; color: var(--nw-primary); }
.tool-call-name {
  min-width: 0;
  overflow: hidden;
  color: var(--nw-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-call-status {
  flex: 0 0 auto;
  padding: 0 6px;
  font-size: calc(11px * var(--nw-ui-scale, 1));
}
.tool-call-status.running { color: var(--nw-warning); }
.tool-call-status.done { color: var(--nw-success); }
.tool-call-status.failed,
.tool-call-error { color: var(--nw-danger); }
.tool-call-error {
  margin: 2px 0 0 19px;
  font-size: calc(12px * var(--nw-ui-scale, 1));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tool-call-empty {
  margin: 2px 0 0 19px;
  font-size: calc(12px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary);
}
.tool-call-items { margin: 2px 0 0 12px; }
.search-progress-item {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 7px;
  min-height: 26px;
  border-radius: var(--nw-radius);
  color: var(--nw-text-secondary);
  font-size: calc(12px * var(--nw-ui-scale, 1));
  line-height: 1.4;
  text-decoration: none;
}
.search-progress-item:hover .search-result-name { color: var(--nw-primary); text-decoration: underline; }
.search-source-mark {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 23px;
  height: 20px;
  color: var(--nw-primary);
}
.search-source-name {
  flex: 0 0 88px;
  overflow: hidden;
  color: var(--nw-text-tertiary);
  font-size: calc(11px * var(--nw-ui-scale, 1));
  text-overflow: ellipsis;
  white-space: nowrap;
}
.search-result-name {
  min-width: 0;
  overflow: hidden;
  color: var(--nw-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (hover: none) {
  .thinking-toggle-icon { opacity: 1; }
}
</style>
