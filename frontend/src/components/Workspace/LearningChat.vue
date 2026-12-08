<!--
  Learning chat: an optional header row (the conversation tabs), then a scrolling message
  feed (max 820px column) with the frosted composer dock overlaid at the bottom. Pending
  quotes and screenshots sit above the composer as attachment chips; the screenshot button
  (desktop app only) sits on the composer's left. Only questions appear here; page
  explanations live in the explanation panel, and the `actions` slot renders under each answer.
  Switching to another conversation shows its latest messages.
-->
<template>
  <div class="chat-area" :class="{ 'has-header': !!$slots.header }" :aria-label="t('chat.threadLabel')">
    <slot name="header" />
    <div class="history">
      <div ref="scrollEl" class="msg-scroll" data-testid="chat-viewport" @scroll.passive="onScroll">
        <div class="msg-list">
          <div v-if="!visibleMessages.length" class="chat-greeting">
            <div class="greeting">{{ emptyTitle || t('chat.emptyTitle') }}</div>
            <p class="greeting-hint">{{ emptyBody || t('chat.emptyBody') }}</p>
          </div>
          <ChatMessage
            v-for="message in visibleMessages"
            :key="message.id"
            :message-id="message.id"
            :role="message.role"
            :content="message.content"
            :reasoning="message.reasoning ?? ''"
            :tools="message.tools ?? []"
            :page-number="message.pageNumber ?? 0"
            :status="message.status"
            :error="message.error ?? undefined"
            :quotes="message.quotes ?? []"
            :screenshots="(message.attachments ?? []).map(id => attachmentUrl(sessionId, id))"
            :editable="message.role === 'user'"
            :editing="editDraft?.messageId === message.id"
            :disabled="disabled || streaming || editSubmitting"
            :branch="message.branch ?? null"
            :budget="message.budget ?? null"
            :show-budget="message.id === lastAnswer?.id"
            @edit="emit('start-edit', message.id)"
            @branch="(requestId) => emit('branch', message.id, requestId)"
            @reveal-page="(page) => emit('reveal-page', page)"
            @reveal-quote="(quote) => emit('reveal-quote', quote)"
          >
            <template v-if="editDraft?.messageId === message.id" #editor>
              <QuestionEditor :draft="editDraft" :changed="editChanged" :disabled="disabled || streaming || editSubmitting"
                :draft-quote="draftQuote" :screenshots-enabled="screenshotsEnabled" :capture-blocked="captureBlocked" :capturing="capturing"
                @update-text="emit('update-edit-text', $event)" @submit="emit('edit', message.id, $event)" @cancel="emit('cancel-edit')"
                @capture="emit('capture')" @remove-quote="emit('remove-quote', $event)" @remove-screenshot="emit('remove-screenshot', $event)"
                @reveal-quote="emit('reveal-quote', $event)" />
            </template>
            <slot name="actions" :message="message" />
          </ChatMessage>
        </div>
        <!-- Room below a short new answer so its top can still reach the top of the feed. -->
        <div ref="roomEl" class="answer-room" :style="{ height: `${answerRoom}px` }" />
        <div class="composer-spacer" :style="{ height: `${dockHeight + 8}px` }" />
      </div>
      <div ref="dockEl" class="composer-dock">
        <Transition name="jump">
          <n-button
            v-if="showJump"
            circle
            size="small"
            class="jump-bottom glass-surface"
            data-testid="jump-to-bottom"
            :aria-label="t('chat.jumpToBottom')"
            :title="t('chat.jumpToBottom')"
            @click="jumpToBottom"
          >
            <template #icon><n-icon :size="16" :component="ArrowDownOutline" /></template>
          </n-button>
        </Transition>
        <div v-if="focusedPage || (!editDraft && (quotes.length || screenshots.length || draftQuote))" class="quote-row" data-testid="pending-quotes">
          <!-- 当前聚焦页始终是第一个引用：问题绑定它，不能删除；点击回到原处。 -->
          <QuoteChip
            v-if="focusedPage"
            :quote="{ kind: 'page', page: focusedPage, text: pageLabel(focusedPage) }"
            pinned
            @open="emit('reveal-page', focusedPage)"
          />
          <template v-if="!editDraft">
          <QuoteChip
            v-for="quote in quotes"
            :key="quote.id"
            :quote="quote"
            removable
            @open="(item) => emit('reveal-quote', item)"
            @remove="(item) => emit('remove-quote', item)"
          />
          <ScreenshotThumb
            v-for="(screenshot, index) in screenshots"
            :key="screenshot.id"
            :src="screenshot.url"
            :index="index + 1"
            removable
            @remove="emit('remove-screenshot', screenshot)"
          />
          <!-- 预览或讲解中尚未点「引用」的选区：虚线预引用，点击「引用」后变成上面的正式引用。 -->
          <QuoteChip v-if="draftQuote" :quote="draftQuote" draft />
          </template>
        </div>
        <ChatComposer
          ref="composer"
          :disabled="disabled || !!editDraft"
          :streaming="streaming"
          @submit="onSubmit"
          @stop="emit('stop')"
        >
          <template v-if="screenshotsEnabled" #leading>
            <ComposerCaptureButton
              :disabled="disabled || !!editDraft"
              :blocked="captureBlocked"
              :capturing="capturing"
              @capture="emit('capture')"
            />
          </template>
        </ChatComposer>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ArrowDownOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { usePageLabel } from '@/lib/learning/page-label.js'
import { resolveQuote } from '@/lib/learning/quotes.js'
import { normalizeMathDelimiters } from '@/lib/learning/math-delimiters.js'
import { attachmentUrl } from '@/api/Index.js'
import ChatMessage from './ChatMessage.vue'
import ChatComposer from './ChatComposer.vue'
import QuestionEditor from './QuestionEditor.vue'
import ComposerCaptureButton from './ComposerCaptureButton.vue'
import QuoteChip from './QuoteChip.vue'
import ScreenshotThumb from './ScreenshotThumb.vue'

const props = defineProps({
  messages: { type: Array, required: true },
  quotes: { type: Array, default: () => [] },
  /** Selection in the preview or the explanation that has not been quoted yet. */
  draftQuote: { type: Object, default: null },
  /** Page the next question is about (the preview's focused page). */
  focusedPage: { type: Number, default: 0 },
  emptyTitle: { type: String, default: '' },
  emptyBody: { type: String, default: '' },
  streaming: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  /** Conversation whose messages are shown; switching follows the new thread from its end. */
  conversationId: { type: String, default: '' },
  /** Session the sent screenshots belong to (their image addresses). */
  sessionId: { type: String, default: '' },
  /** Screenshot button on the composer (desktop app only). */
  screenshotsEnabled: { type: Boolean, default: false },
  /** Screenshots waiting to be sent with the next question: [{ id, url }]. */
  screenshots: { type: Array, default: () => [] },
  /** Why the screenshot button is disabled ('' = enabled). */
  captureBlocked: { type: String, default: '' },
  capturing: { type: Boolean, default: false },
  editDraft: { type: Object, default: null },
  editChanged: { type: Boolean, default: false },
  editSubmitting: { type: Boolean, default: false },
})
const emit = defineEmits(['send', 'stop', 'reveal-page', 'reveal-quote', 'remove-quote', 'capture', 'remove-screenshot',
  'start-edit', 'update-edit-text', 'cancel-edit', 'edit', 'branch'])

const visibleMessages = computed(() => props.messages.filter(message => message.kind !== 'explain'))
const pageLabel = usePageLabel()

// A fresh turn first pins the user's question. Once final answer text becomes visible, pin the answer's reasoning
// and final text together exactly once; later streaming growth never pulls the reader to the bottom.
// Opening the thread or switching conversations shows its end instead.
// 「回到底部」 shows once the reader is this far above the end of the thread.
const JUMP_THRESHOLD = 240
const scrollEl = ref(null)
const dockEl = ref(null)
const composer = ref(null)
const dockHeight = ref(0)
const showJump = ref(false)
/** Empty space under the thread that lets the pinned answer's top reach the top of the feed. */
const answerRoom = ref(0)
const roomEl = ref(null)
/** The answer whose top stays at the top of the feed while it is short (null = none). */
let pinnedAnswer = null
let dockObserver = null
let feedObserver = null

function onScroll() {
  const element = scrollEl.value
  if (!element) return
  showJump.value = element.scrollHeight - element.clientHeight - element.scrollTop > JUMP_THRESHOLD
}

function answerElement(id) {
  // Message ids are UUIDs: safe inside an attribute selector as they are.
  return scrollEl.value?.querySelector(`[data-testid="message"][data-message-id="${id}"]`) ?? null
}

/** Scroll offset that puts `element`'s top at the top of the feed. */
function topOffset(element) {
  const box = scrollEl.value.getBoundingClientRect()
  const padding = parseFloat(getComputedStyle(scrollEl.value).paddingTop) || 0
  return scrollEl.value.scrollTop + element.getBoundingClientRect().top - box.top - padding
}

/**
 * Room needed below the thread so the pinned answer's top can sit at the top (0 once it fills the view). Measured from
 * where the room starts, not from scrollHeight: scrollHeight never drops below the view height, so it hides how short
 * the content really is.
 */
function measureRoom() {
  const element = pinnedAnswer && answerElement(pinnedAnswer)
  const scroller = scrollEl.value
  if (!element || !scroller || !roomEl.value) {
    answerRoom.value = 0
    return
  }
  const roomStart = scroller.scrollTop + roomEl.value.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  const after = dockHeight.value + 8 + (parseFloat(getComputedStyle(scroller).paddingBottom) || 0)
  answerRoom.value = Math.max(0, Math.ceil(topOffset(element) + scroller.clientHeight - roomStart - after))
}

async function revealAnswer(id) {
  pinnedAnswer = id
  await nextTick()
  const element = answerElement(id)
  if (!element || !scrollEl.value) return
  measureRoom()
  await nextTick()
  const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  scrollEl.value.scrollTo({ top: topOffset(element), behavior: smooth ? 'smooth' : 'auto' })
}

async function scrollToBottom() {
  pinnedAnswer = null
  answerRoom.value = 0
  await nextTick()
  const element = scrollEl.value
  if (element) element.scrollTop = element.scrollHeight
  onScroll()
}
function jumpToBottom() {
  pinnedAnswer = null
  answerRoom.value = 0
  showJump.value = false
  const element = scrollEl.value
  const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  void nextTick(() => element?.scrollTo({ top: element.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }))
}

// Existing answers (restoring or switching a branch) never trigger the new-turn scroll.
const lastAnswer = computed(() => visibleMessages.value.findLast(message => message.role === 'assistant') ?? null)
const finalAnswerVisible = computed(() => !!normalizeMathDelimiters(lastAnswer.value?.content ?? '', true, true).trim())
let answersSeen = new Set()
let activeTurn = null
let answerPinned = false
function rememberAnswers() {
  answersSeen = new Set(visibleMessages.value.filter(message => message.role === 'assistant').map(message => message.id))
}
watch(() => [lastAnswer.value?.id, finalAnswerVisible.value], ([id, finalVisible]) => {
  const fresh = lastAnswer.value?.status === 'pending' || lastAnswer.value?.status === 'streaming'
  if (id && fresh && !answersSeen.has(id)) {
    activeTurn = id
    answerPinned = false
    const question = visibleMessages.value.findLast(message => message.role === 'user' && message.requestId === lastAnswer.value.requestId)
    void revealAnswer(finalVisible ? id : question?.id ?? id)
    answerPinned = finalVisible
  } else if (id && id === activeTurn && finalVisible && !answerPinned) {
    answerPinned = true
    void revealAnswer(id)
  }
  rememberAnswers()
}, { flush: 'post' })
watch(() => props.conversationId, () => {
  activeTurn = null
  answerPinned = false
  rememberAnswers()
  showJump.value = false
  void scrollToBottom()
})

function onSubmit(text) {
  emit('send', text)
}

function focus() { composer.value?.focus() }

/** Scroll a quoted answer's text to the middle of the feed. Returns its range, or null when it is gone. */
function revealQuote(quote) {
  const element = scrollEl.value
  const range = element ? resolveQuote(element, quote) : null
  if (!range || !element) return null
  pinnedAnswer = null
  const rect = range.getBoundingClientRect(), box = element.getBoundingClientRect()
  const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  element.scrollTo({ top: element.scrollTop + rect.top + rect.height / 2 - (box.top + box.height / 2), behavior: smooth ? 'smooth' : 'auto' })
  return range
}
defineExpose({ focus, revealQuote })

onMounted(() => {
  dockObserver = new ResizeObserver(() => {
    dockHeight.value = Math.round(dockEl.value?.getBoundingClientRect().height ?? 0)
  })
  dockObserver.observe(dockEl.value)
  // The pinned answer grows while streaming (and the view resizes): keep just enough room under it.
  feedObserver = new ResizeObserver(() => { if (pinnedAnswer) measureRoom() })
  feedObserver.observe(scrollEl.value)
  const list = scrollEl.value?.querySelector('.msg-list')
  if (list) feedObserver.observe(list)
  rememberAnswers()
  void scrollToBottom()
})
onBeforeUnmount(() => {
  dockObserver?.disconnect()
  feedObserver?.disconnect()
})
</script>

<style scoped>
.chat-area {
  width: 100%;
  height: 100%;
  position: relative;
  background: linear-gradient(180deg, transparent 0%, var(--nw-bg-base) 38%, var(--nw-bg-base) 100%);
  -webkit-backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
/* Under the tab bar the conversation is the colour of the open tab, so the tab runs down into it. */
.chat-area.has-header .history { background: var(--nw-bg-base); }
.history {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-height: 0;
  position: relative;
}
.msg-scroll {
  isolation: isolate;
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 52px 24px 16px;
  min-height: 0;
}
/* The header row takes the collapse button's row; without it the feed leaves that room itself. */
.chat-area.has-header .msg-scroll { padding-top: 16px; }
.msg-list {
  width: 100%;
  max-width: 820px;
  min-width: 0;
  margin: 0 auto;
}
.composer-spacer { flex: 0 0 auto; }
.chat-greeting {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 240px;
  text-align: center;
}
.greeting { font-size: 22px; font-weight: 500; color: var(--nw-text-primary); }
.greeting-hint {
  margin: 0;
  max-width: 20rem;
  font-size: 13px;
  line-height: 1.75;
  color: var(--nw-text-tertiary);
  white-space: pre-line;
}
/* Composer dock: frosted gradient over the thread, opaque at the bottom. */
.composer-dock {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  padding: 8px 16px 14px;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--nw-bg-base) 50%, transparent) 0%,
    color-mix(in srgb, var(--nw-bg-base) 85%, transparent) 40%,
    var(--nw-bg-base) 75%
  );
  -webkit-backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.composer-dock > * { width: min(820px, 100%); }
/* 「回到底部」: centred just above the input area. */
.composer-dock > .jump-bottom {
  position: absolute;
  top: -40px;
  left: 50%;
  width: 32px;
  height: 32px;
  transform: translateX(-50%);
  background: var(--nw-glass-bg, var(--nw-bg-elevated));
  -webkit-backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  border: 1px solid var(--nw-border);
  box-shadow: 0 4px 14px var(--nw-shadow, rgba(15, 23, 42, 0.12));
}
.jump-enter-active,
.jump-leave-active { transition: opacity 160ms ease, transform 160ms ease; }
.jump-enter-from,
.jump-leave-to { opacity: 0; transform: translate(-50%, 6px); }
@media (prefers-reduced-motion: reduce) {
  .jump-enter-active,
  .jump-leave-active { transition: none; }
}
/* 引用与截图放不下时横向滚动查看：不换行，卡片按自身宽度排开。 */
.quote-row {
  display: flex;
  flex-wrap: nowrap;
  align-items: flex-end;
  gap: 6px;
  overflow-x: auto;
  overflow-y: hidden;
  padding-bottom: 2px;
}
</style>
