<!--
  One chat message: the assistant reply is a document block (spinner + rotating
  thinking label + skeleton until the first token), the user message is a
  right-aligned tinted bubble with its quotes and screenshots above it (attachment
  position) and, below it on the right as plain text, the page it was asked about.
  The default slot renders under the assistant reply.
-->
<template>
  <div class="msg" :class="role" data-testid="message" :data-page="pageNumber" :data-status="status" :data-message-id="messageId || undefined">
    <div v-if="role === 'assistant'" class="doc">
      <GenerationFeedback v-if="waiting" :has-visible-content="false" />
      <ReasoningSection v-if="reasoning.trim() || tools.length" :reasoning="reasoning" :tools="tools" :active="thinking" />
      <n-skeleton v-if="waiting || (thinking && !answerVisible)" class="reply-skeleton" text :repeat="3" />
      <!-- A finished answer is a quote source (its text only, not the reasoning); one still streaming is not. -->
      <div
        v-if="answerVisible"
        class="answer-body"
        v-bind="quotable ? { 'data-quote-root': '', 'data-quote-kind': 'answer', 'data-quote-page': pageNumber, 'data-quote-message': messageId } : {}"
      >
        <MarkdownContent
          :content="content"
          :streaming="status === 'pending' || status === 'streaming'"
          @reveal-page="(page) => emit('reveal-page', page)"
        />
      </div>
      <p v-else-if="!waiting && !thinking && (status === 'stopped' || status === 'error')" class="msg-empty">
        {{ status === 'stopped' ? t('chat.noAnswer') : t('chat.failedAnswer') }}
      </p>
      <p v-if="status === 'stopped'" class="msg-stopped">{{ t('explanation.stopped') }}</p>
      <p v-if="status === 'error'" class="msg-error">{{ error ?? t('chat.answerFailed') }}</p>
      <slot />
    </div>
    <div v-else class="user-col">
      <div v-if="quotes.length || screenshots.length" class="attachment-row">
        <QuoteChip
          v-for="quote in quotes"
          :key="quote.id"
          :quote="quote"
          @open="(item) => emit('reveal-quote', item)"
        />
        <ScreenshotThumb v-for="(src, index) in screenshots" :key="src" :src="src" :index="index + 1" />
      </div>
      <div class="bubble">
        <div class="user-text">{{ content }}</div>
      </div>
      <n-button
        v-if="pageNumber"
        text
        size="tiny"
        class="msg-page"
        data-testid="message-page"
        :aria-label="t('chat.backTo', { label: pageLabel(pageNumber) })"
        @click="emit('reveal-page', pageNumber)"
      >{{ pageLabel(pageNumber) }}</n-button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { NButton, NSkeleton } from 'naive-ui'
import { t } from '@/i18n/Index.js'
import { normalizeMathDelimiters } from '@/lib/learning/math-delimiters.js'
import { usePageLabel } from '@/lib/learning/page-label.js'
import MarkdownContent from './MarkdownContent.vue'
import GenerationFeedback from './GenerationFeedback.vue'
import QuoteChip from './QuoteChip.vue'
import ReasoningSection from './ReasoningSection.vue'
import ScreenshotThumb from './ScreenshotThumb.vue'

const props = defineProps({
  role: { type: String, required: true },
  content: { type: String, default: '' },
  /** Persisted model reasoning for this answer ('' when the model returned none). */
  reasoning: { type: String, default: '' },
  /** The answer's tool calls, shown in the reasoning timeline (empty when the model called none). */
  tools: { type: Array, default: () => [] },
  /** 提问针对的页（0 = 没有页）。 */
  pageNumber: { type: Number, default: 0 },
  status: { type: String, required: true },
  error: { type: String, default: undefined },
  quotes: { type: Array, default: () => [] },
  /** Image addresses of the screenshots sent with this question. */
  screenshots: { type: Array, default: () => [] },
  /** Message id: a finished answer becomes a quote source under it. */
  messageId: { type: String, default: '' },
})
const emit = defineEmits(['reveal-page', 'reveal-quote'])
const pageLabel = usePageLabel()

const answerVisible = computed(() => !!normalizeMathDelimiters(props.content, true, true).trim())
const waiting = computed(() => (props.status === 'pending' || props.status === 'streaming')
  && !answerVisible.value && !props.reasoning.trim() && !props.tools.length)
// Reasoning is still arriving (or the answer has not started yet) while streaming.
const thinking = computed(() => (props.status === 'pending' || props.status === 'streaming')
  && !answerVisible.value)
const quotable = computed(() => !!props.messageId && props.status === 'completed' && props.pageNumber > 0)
</script>

<style scoped>
.msg { display: flex; margin: 8px 0; }
.msg.assistant { justify-content: stretch; margin: 18px 0 26px; }
.msg.user { justify-content: flex-end; }
.doc {
  flex: 1 1 auto;
  width: 100%;
  font-size: 15px;
  line-height: 1.75;
  color: var(--nw-text-primary);
  word-break: break-word;
  text-align: left;
  min-width: 0;
}
.reply-skeleton { margin: 4px 0 6px 0; }
.msg-empty { margin: 0; font-size: 12px; color: var(--nw-text-tertiary); }
.msg-stopped { margin: 8px 0 0; font-size: 12px; color: var(--nw-warning); }
.msg-error { margin: 8px 0 0; font-size: 12px; color: var(--nw-danger); }
.user-col {
  max-width: 78%;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}
.bubble {
  padding: 10px 14px;
  border-radius: 16px;
  font-size: 14px;
  line-height: 1.6;
  color: var(--nw-text-primary);
  word-break: break-word;
  background: var(--nw-bubble-user);
  border: 1px solid var(--nw-bubble-user-border);
  white-space: pre-wrap;
}
.user-text { white-space: pre-wrap; }
/* 引用卡片与截图混排：贴底对齐；放不下时整行横向滚动（不换行、不压缩卡片）。 */
.attachment-row {
  display: flex;
  flex-wrap: nowrap;
  align-items: flex-end;
  gap: 6px;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  padding-bottom: 2px;
}
/* 放得下时整行像气泡一样靠右；放不下时 auto 外边距归零，从第一张卡片开始横向滚动。 */
.attachment-row > :first-child { margin-left: auto; }
.msg-page {
  margin-top: -2px;
  font-size: 12px;
  color: var(--nw-text-tertiary);
}
.msg-page:hover { color: var(--nw-primary); }
</style>
