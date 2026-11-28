<!--
  Explanation panel content (left column of the learning area): the explanation
  of the focused page only. Scrolling or jumping to another page in the preview
  switches it. While waiting for the first token the body shows a centred
  spinner; a page without an explanation offers 「讲解本页」. The text is a quote
  source like the pages (LearningArea turns a finished selection into a quote).
-->
<template>
  <section
    class="page-explanation"
    data-testid="page-explanation"
    :data-page="page"
    :aria-busy="busy"
    :aria-label="t('explanation.title', { page })"
  >
    <header class="page-explanation-head">
      <n-icon :size="15" :component="SparklesOutline" class="page-explanation-head-icon" />
      <span class="page-explanation-title" data-testid="explanation-title">{{ t('explanation.title', { page }) }}</span>
    </header>
    <div ref="scrollEl" class="page-explanation-scroll" data-testid="explanation-scroll">
      <div v-if="waiting" class="page-explanation-spinner">
        <n-spin :size="28" data-testid="explanation-spinner" />
      </div>
      <template v-else-if="shown.length">
        <article
          v-for="item in shown"
          :key="item.message.id"
          class="page-explanation-body"
          :class="{ 'is-draft': item.draft && shown.length > 1 }"
          data-testid="explanation-message"
          :data-status="item.message.status"
          data-quote-root
          data-quote-kind="explanation"
          :data-quote-page="page"
          :data-quote-message="item.message.id"
        >
          <ReasoningSection
            v-if="item.message.reasoning?.trim()"
            :reasoning="item.message.reasoning"
            :active="reasoningActive(item.message)"
          />
          <MarkdownContent
            :content="item.message.content"
            :streaming="item.message.status === 'pending' || item.message.status === 'streaming'"
          />
          <p v-if="!item.message.content && item.message.status !== 'pending' && item.message.status !== 'streaming'" class="page-explanation-note">
            {{ t('explanation.empty') }}
          </p>
          <p v-if="item.message.status === 'stopped'" class="page-explanation-status">{{ t('explanation.stopped') }}</p>
          <p v-if="item.message.status === 'error'" class="page-explanation-error">{{ item.message.error ?? t('explanation.failed') }}</p>
        </article>
        <div v-if="!presentation.formal && !busy" class="page-explanation-actions">
          <n-button size="small" secondary type="primary" data-testid="explanation-retry" :disabled="disabled" @click="emit('explain', page)">
            <template #icon><n-icon :component="RefreshOutline" /></template>
            {{ t('explanation.retry') }}
          </n-button>
        </div>
      </template>
      <div v-else class="page-explanation-empty" data-testid="explanation-empty">
        <p class="page-explanation-empty-text">{{ t('explanation.none') }}</p>
        <n-button type="primary" round data-testid="explanation-start" :disabled="disabled" @click="emit('explain', page)">
          <template #icon><n-icon :component="SparklesOutline" /></template>
          {{ t('explanation.start') }}
        </n-button>
      </div>
      <n-button
        v-if="explainingPage && explainingPage !== page"
        text
        size="small"
        class="page-explanation-elsewhere"
        data-testid="explanation-elsewhere"
        @click="emit('reveal-page', explainingPage)"
      >
        <template #icon><n-spin :size="12" /></template>
        {{ t('explanation.elsewhere', { page: explainingPage }) }}
      </n-button>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { NButton, NIcon, NSpin } from 'naive-ui'
import { RefreshOutline, SparklesOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { normalizeMathDelimiters } from '@/lib/learning/math-delimiters.js'
import { resolveQuote } from '@/lib/learning/quotes.js'
import MarkdownContent from './MarkdownContent.vue'
import ReasoningSection from './ReasoningSection.vue'

const props = defineProps({
  /** The focused page. */
  page: { type: Number, required: true },
  /** { formal, draft, busy } of the focused page, or null when it was never explained. */
  presentation: { type: Object, default: null },
  /** Page whose explanation is being generated (any page), or null. */
  explainingPage: { type: Number, default: null },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['explain', 'reveal-page'])

const scrollEl = ref(null)

const visible = (message) => !!normalizeMathDelimiters(message?.content ?? '', true, true).trim()
const hasReasoning = (message) => !!String(message?.reasoning ?? '').trim()
const busy = computed(() => !!props.presentation?.busy)
// A draft that already streamed reasoning is shown (with its 「思考中…」 header)
// instead of the first-token spinner.
const waiting = computed(() => busy.value && !visible(props.presentation.draft) && !hasReasoning(props.presentation.draft))
const reasoningActive = (message) => (message.status === 'pending' || message.status === 'streaming') && !visible(message)
const shown = computed(() => {
  if (!props.presentation) return []
  const { formal, draft } = props.presentation
  if (busy.value) return draft ? [{ message: draft, draft: true }] : []
  return [
    ...(formal ? [{ message: formal, draft: false }] : []),
    ...(draft ? [{ message: draft, draft: true }] : []),
  ]
})

// Another page's explanation starts at its top.
watch(() => props.page, () => { if (scrollEl.value) scrollEl.value.scrollTop = 0 })

/** Scroll a quote of this page's explanation into the middle of the panel. Resolves its range, or null when the text is gone. */
async function revealQuote(quote, timeout = 1500) {
  const started = performance.now()
  let range = null
  while (!range && performance.now() - started < timeout) {
    await nextTick()
    range = scrollEl.value ? resolveQuote(scrollEl.value, quote) : null
    if (!range) await new Promise(resolve => requestAnimationFrame(resolve))
  }
  const element = scrollEl.value
  if (!range || !element) return null
  const rect = range.getBoundingClientRect(), box = element.getBoundingClientRect()
  const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  element.scrollTo({ top: element.scrollTop + rect.top + rect.height / 2 - (box.top + box.height / 2), behavior: smooth ? 'smooth' : 'auto' })
  return range
}

defineExpose({ revealQuote })
</script>

<style scoped>
.page-explanation {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--nw-bg-base);
}
/* Leaves room on the right for the panel's collapse button. */
.page-explanation-head {
  display: flex;
  flex: 0 0 48px;
  align-items: center;
  gap: 8px;
  height: 48px;
  padding: 0 48px 0 18px;
  border-bottom: 1px solid var(--nw-border-soft);
  color: var(--nw-text-primary);
  font-size: 14px;
  font-weight: 600;
}
.page-explanation-head-icon { flex: 0 0 auto; color: var(--nw-primary); }
.page-explanation-title { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.page-explanation-scroll {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 14px 18px 20px;
  user-select: text;
}
.page-explanation-spinner,
.page-explanation-empty {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
}
.page-explanation-empty-text { margin: 0; font-size: 13px; color: var(--nw-text-tertiary); }
.page-explanation-body + .page-explanation-body { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--nw-border-soft); }
.page-explanation-note { margin: 0; font-size: 12px; color: var(--nw-text-tertiary); }
.page-explanation-status { margin: 6px 0 0; font-size: 12px; color: var(--nw-warning); }
.page-explanation-error { margin: 6px 0 0; font-size: 12px; color: var(--nw-danger); }
.page-explanation-actions { display: flex; justify-content: flex-end; margin-top: 12px; }
/* Another page is being explained: a quiet link at the bottom of the panel. */
.page-explanation-elsewhere {
  position: sticky;
  bottom: 0;
  display: flex;
  margin: 16px auto 0;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--nw-bg-alt);
  color: var(--nw-text-secondary);
  font-size: 12px;
}
</style>
