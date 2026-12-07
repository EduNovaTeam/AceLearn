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
      <div v-if="answerVisible" class="message-actions answer-actions">
        <n-button text size="tiny" data-testid="message-copy" :aria-label="copyLabel" :title="copyLabel" @click="copyText">
          <n-icon :size="15" :component="copied ? CheckmarkOutline : CopyOutline" />
        </n-button>
        <ContextBudgetIndicator v-if="showBudget && budget" :budget="budget" />
      </div>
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
      <div class="bubble" :class="{ 'is-editing': editing }">
        <n-input v-if="editing" ref="editor" v-model:value="draft" type="textarea" :autosize="{ minRows: 2, maxRows: 10 }"
          :maxlength="4000" :input-props="{ 'aria-label': t('messageActions.editText') }" @keydown="editKeydown" />
        <div v-else class="user-text">{{ content }}</div>
        <div v-if="editing" class="edit-actions">
          <n-button size="tiny" @click="editing = false">{{ t('messageActions.cancel') }}</n-button>
          <n-button size="tiny" type="primary" :disabled="!canEditSend" data-testid="message-edit-send" @click="sendEdit">{{ t('messageActions.send') }}</n-button>
        </div>
      </div>
      <div class="message-actions user-actions">
        <n-button v-if="editable && !editing" text size="tiny" data-testid="message-edit" :disabled="disabled"
          :aria-label="t('messageActions.edit')" :title="t('messageActions.edit')" @click="startEdit">
          <n-icon :size="15" :component="PencilOutline" />
        </n-button>
        <n-button text size="tiny" data-testid="message-copy" :aria-label="copyLabel" :title="copyLabel" @click="copyText">
          <n-icon :size="15" :component="copied ? CheckmarkOutline : CopyOutline" />
        </n-button>
        <n-button v-if="pageNumber" text size="tiny" class="msg-page" data-testid="message-page"
          :aria-label="t('chat.backTo', { label: pageLabel(pageNumber) })" @click="emit('reveal-page', pageNumber)">
          {{ pageLabel(pageNumber) }}
        </n-button>
      </div>
      <div v-if="branch?.requestIds.length > 1" class="message-branches" data-testid="message-branches" :aria-label="t('messageActions.branch')">
        <n-button text size="tiny" :disabled="disabled || branch.index === 0" :aria-label="t('messageActions.previous')"
          @click="emit('branch', branch.requestIds[branch.index - 1])">&lt;</n-button>
        <span>{{ branch.index + 1 }}/{{ branch.requestIds.length }}</span>
        <n-button text size="tiny" :disabled="disabled || branch.index >= branch.requestIds.length - 1" :aria-label="t('messageActions.next')"
          @click="emit('branch', branch.requestIds[branch.index + 1])">&gt;</n-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NIcon, NInput, NSkeleton } from 'naive-ui'
import { CheckmarkOutline, CopyOutline, PencilOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { normalizeMathDelimiters } from '@/lib/learning/math-delimiters.js'
import { usePageLabel } from '@/lib/learning/page-label.js'
import MarkdownContent from './MarkdownContent.vue'
import GenerationFeedback from './GenerationFeedback.vue'
import QuoteChip from './QuoteChip.vue'
import ReasoningSection from './ReasoningSection.vue'
import ScreenshotThumb from './ScreenshotThumb.vue'
import ContextBudgetIndicator from './ContextBudgetIndicator.vue'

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
  editable: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  branch: { type: Object, default: null },
  budget: { type: Object, default: null },
  showBudget: { type: Boolean, default: false },
})
const emit = defineEmits(['reveal-page', 'reveal-quote', 'edit', 'branch'])
const pageLabel = usePageLabel()

const answerVisible = computed(() => !!normalizeMathDelimiters(props.content, true, true).trim())
const waiting = computed(() => (props.status === 'pending' || props.status === 'streaming')
  && !answerVisible.value && !props.reasoning.trim() && !props.tools.length)
// Reasoning is still arriving (or the answer has not started yet) while streaming.
const thinking = computed(() => (props.status === 'pending' || props.status === 'streaming')
  && !answerVisible.value)
const quotable = computed(() => !!props.messageId && props.status === 'completed' && props.pageNumber > 0)

const copied = ref(false)
const copyFailed = ref(false)
let copyTimer
const copyLabel = computed(() => t(copied.value ? 'messageActions.copied' : copyFailed.value ? 'messageActions.copyFailed' : 'messageActions.copy'))
async function copyText() {
  try {
    await navigator.clipboard.writeText(props.content)
    copied.value = true
    copyFailed.value = false
  } catch {
    copied.value = false
    copyFailed.value = true
  }
  clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copied.value = false; copyFailed.value = false }, 1400)
}
onBeforeUnmount(() => clearTimeout(copyTimer))

const editing = ref(false)
const draft = ref('')
const editor = ref(null)
const canEditSend = computed(() => !props.disabled && draft.value.trim().length > 0 && draft.value.trim().length <= 4000 && draft.value.trim() !== props.content.trim())
async function startEdit() {
  draft.value = props.content
  editing.value = true
  await nextTick()
  editor.value?.focus()
}
function sendEdit() {
  if (!canEditSend.value) return
  emit('edit', draft.value.trim())
  editing.value = false
}
function editKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') editing.value = false
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendEdit() }
}
watch(() => props.messageId, () => { editing.value = false })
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
.message-actions { display: flex; align-items: center; gap: 10px; min-height: 20px; color: var(--nw-text-tertiary); }
.answer-actions { margin-top: 8px; }
.user-actions { justify-content: flex-end; }
.message-branches { display: flex; align-items: center; gap: 10px; color: var(--nw-text-tertiary); font-size: 12px; }
.bubble.is-editing { width: min(400px, 100%); min-width: 200px; }
.edit-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
</style>
