<!--
  Learning area of the open session (remounted per session through the
  parent's key), three columns side by side: the focused page's explanation on
  the left, the file preview in the middle and the chat on the right. Both side
  columns can be resized and collapsed. Owns the pending quotes shared by all
  three: a selection on a page or in the explanation adds a quote, the chat
  shows and sends them, and quote chips / page labels reveal their source.
  Also owns the pending screenshots: in the desktop app the composer's screenshot
  button opens a region overlay over this area; the framed part of the window is
  captured, uploaded and sent with the next question.
-->
<template>
  <div ref="root" class="learning-area" data-testid="learning-area">
    <SidePanel
      ref="explanationPanel"
      name="explanation"
      side="left"
      :preferences="app.explanationPanel"
      :spec="EXPLANATION_PANEL"
      :width="layout.explanation.width"
      :max="layout.explanation.max"
      :on-change="coordinator.setExplanationPanel"
      :generating="explaining"
      :retracted="!columns.explanation"
    >
      <PageExplanation
        ref="explanation"
        :page="shownPage"
        :title="markdown ? t('explanation.sectionTitle', { title: pageLabel(shownPage) }) : ''"
        :section="!!markdown"
        :presentation="presentations.get(shownPage) ?? null"
        :pages="explanationPages"
        :disabled="disabled"
        @explain="onExplain"
        @reveal-page="revealPage"
      />
    </SidePanel>
    <MissingDocument
      v-if="app.document.missing"
      :document="app.document"
      :disabled="disabled"
      @relink="onRelink"
    />
    <DocumentPreview
      v-else
      ref="preview"
      :workspace="workspace"
      :document="app.document"
      :explained="explainedPages"
      :explainable="columns.explanation"
      :disabled="disabled"
      :heading-depth="headingDepth"
      :translator="translator"
      :translation="app.translation"
      @explain="onExplain"
      @focus="controller.focusPage"
      @locate="(page) => { rawPage = page }"
      @rendered="renderTick++"
      @translation-settings="coordinator.setTranslation"
      @directory="openDirectory"
    />
    <SidePanel
      ref="chatPanel"
      name="chat"
      side="right"
      :preferences="app.chatPanel"
      :spec="CHAT_PANEL"
      :width="layout.chat.width"
      :max="layout.chat.max"
      :on-change="coordinator.setChatPanel"
      :generating="answering"
      :retracted="!columns.chat"
      @toggled="onChatToggled"
    >
      <LearningChat
        ref="chat"
        :messages="conversationMessages"
        :quotes="quotes"
        :draft-quote="draftQuote"
        :focused-page="workspace.currentPage"
        :streaming="asking"
        :disabled="disabled || switching"
        :conversation-id="snapshot.conversationId ?? ''"
        :session-id="app.activeSessionId"
        :screenshots-enabled="!!capture"
        :screenshots="screenshots"
        :capture-blocked="captureBlocked"
        :capturing="capturing"
        :edit-draft="editDraft"
        :edit-changed="editChanged"
        :edit-submitting="editSubmitting"
        @start-edit="startEditQuestion"
        @cancel-edit="cancelEditQuestion"
        @update-edit-text="text => { if (editDraft) editDraft.text = text }"
        @send="onSend"
        @stop="controller.stop('question')"
        @edit="onEditQuestion"
        @branch="(messageId, requestId) => controller.selectBranch(messageId, requestId)"
        @reveal-page="revealPage"
        @reveal-quote="revealQuote"
        @remove-quote="removeQuote"
        @capture="openScreenshot"
        @remove-screenshot="removeScreenshot"
      >
        <template #header>
          <ChatTabs
            :tabs="conversationTabs"
            :active-id="snapshot.conversationId"
            :disabled="disabled"
            @select="controller.selectConversation"
            @create="onCreateConversation"
            @close="(id) => controller.closeConversation(id)"
            @reorder="(ids) => controller.reorderConversations(ids)"
          />
        </template>
      </LearningChat>
    </SidePanel>
    <div
      v-if="selection.action.value"
      class="quote-action"
      data-quote-action
      :style="{ left: `${selection.action.value.x}px`, top: `${selection.action.value.y}px` }"
      @pointerdown.prevent
      @mousedown.prevent
    >
      <n-button size="small" type="primary" data-testid="quote-selection" :data-tooltip="t('shortcuts.quote')" data-shortcut="quote" @click="selection.confirm">
        <template #icon><n-icon :component="ChatbubbleEllipsesOutline" /></template>
        {{ t('chat.quoteSelection') }}
      </n-button>
    </div>
    <RegionScreenshotOverlay
      v-if="screenshotActive"
      :root="root"
      @confirm="onScreenshotConfirm"
      @cancel="screenshotActive = false"
    />
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { NButton, NIcon, useMessage } from 'naive-ui'
import { ChatbubbleEllipsesOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { apiDeleteAttachment, apiUploadAttachment, attachmentUrl } from '@/api/Index.js'
import { useAppSettings } from '@/composables/useAppSettings.js'
import { useExternalStore } from '@/composables/useExternalStore.js'
import { useQuoteSelection } from '@/composables/useQuoteSelection.js'
import { useShortcuts } from '@/composables/useShortcuts.js'
import { adjacentTab } from '@/lib/shortcuts.js'
import { chatSettings } from '@/lib/learning/chat-settings.js'
import { visibleConversationMessages, withBranchInfo } from '@/lib/learning/controller.js'
import { readingSettings } from '@/lib/learning/reading-settings.js'
import { pageExplanation } from '@/lib/learning/explanations.js'
import { PAGE_COUNT, PAGE_LABEL } from '@/lib/learning/page-label.js'
import {
  FLASH_HIGHLIGHT, paintHighlight, QUOTE_HIGHLIGHT, resolveQuote, sameQuote, storedQuotes,
} from '@/lib/learning/quotes.js'
import { desktopCapture, questionAcceptsImages } from '@/lib/learning/screenshots.js'
import { CHAT_PANEL, EXPLANATION_PANEL, panelLayout } from '@/lib/layout/panels.js'
import { targetLanguage } from '@/lib/translation/languages.js'
import { PreviewTranslator } from '@/lib/translation/translator.js'
import DocumentPreview from './DocumentPreview.vue'
import PageExplanation from './PageExplanation.vue'
import SidePanel from './SidePanel.vue'
import LearningChat from './LearningChat.vue'
import ChatTabs from './ChatTabs.vue'
import RegionScreenshotOverlay from './RegionScreenshotOverlay.vue'
import MissingDocument from './MissingDocument.vue'

const props = defineProps({
  coordinator: { type: Object, required: true },
  app: { type: Object, required: true },
})

const message = useMessage()
const controller = props.app.controller
const snapshot = useExternalStore(() => props.app.controller)
const workspace = computed(() => snapshot.value.workspace)
const disabled = computed(() => props.app.busy || !props.app.ready)
/** 各通道的生成状态：每页讲解各自独立（可同时生成多页）；提问只锁打开的对话的发送，其它对话可以同时回答。 */
const switching = computed(() => snapshot.value.phases.question === 'switching')
const asking = computed(() => !switching.value && snapshot.value.phases.question !== 'idle')
const answering = computed(() => Object.values(snapshot.value.questionPhases).some(phase => phase !== 'switching'))
const explaining = computed(() => Object.keys(snapshot.value.explainPhases).length > 0)
/** The open conversation's questions and answers (explanations live in the left column). */
const conversationMessages = computed(() => {
  const { messages, conversations, conversationId } = snapshot.value
  const conversation = conversations.find(item => item.id === conversationId)
  return withBranchInfo(visibleConversationMessages(messages, conversation), conversation, messages)
    .filter(message => message.kind === 'question')
})

const root = ref(null)
const preview = ref(null)
const explanationPanel = ref(null)
const chatPanel = ref(null)
const explanation = ref(null)
const chat = ref(null)
const areaWidth = ref(0)
const renderTick = ref(0)
const quotes = ref([])
/** Selection waiting for 「引用」: shown dashed above the composer, not sent. */
const draftQuote = ref(null)
// 切走时仍在保存的编辑归原对话所有。成功后释放草稿，失败后切回可继续编辑。
const editDrafts = ref(new Map())
const editDraft = computed(() => editDrafts.value.get(snapshot.value.conversationId) ?? null)
const editSubmitting = computed(() => !!editDraft.value?.submitting)
const activeQuotes = computed({
  get: () => editDraft.value?.quotes ?? quotes.value,
  set: value => { if (editDraft.value) editDraft.value.quotes = value; else quotes.value = value },
})
const editChanged = computed(() => {
  const draft = editDraft.value
  const original = draft && conversationMessages.value.find(item => item.id === draft.messageId)
  return !!original && (draft.text.trim() !== original.content.trim()
    || JSON.stringify(storedQuotes(draft.quotes)) !== JSON.stringify(storedQuotes(original.quotes))
    || JSON.stringify(draft.screenshots.map(item => item.id)) !== JSON.stringify(original.attachments ?? []))
})
let observer = null
let flashTimer = null

// ── 「一键翻译」: one translator per session (this component is remounted per session) ──
const translator = new PreviewTranslator({ sessionId: props.app.activeSessionId, document: props.app.document })
const unregisterDocumentTasks = props.coordinator.registerDocumentTasks(props.app.activeSessionId, {
  settle: () => translator.settle(),
  resume: () => translator.resume(),
})
watch(() => [props.app.translation.sourceLanguage, targetLanguage(props.app.translation)], ([source, target]) => {
  translator.configure({ source, target })
}, { immediate: true })

/** The courseware file is gone: take the file the user picked again (the coordinator reopens the session). */
async function onRelink(file) {
  await props.coordinator.relink(file)
}

// ── Columns: 「设置 → 阅读」 can turn either side column off (it then takes no room) ──
const { settings: appSettings } = useAppSettings()
watch(() => readingSettings(appSettings.value).filterFormula,
  value => translator.setFormulaFilter(value), { immediate: true })
const columns = computed(() => {
  const { showExplanation, showChat } = readingSettings(appSettings.value)
  return { explanation: showExplanation, chat: showChat }
})
const layout = computed(() => panelLayout(areaWidth.value, props.app.explanationPanel, props.app.chatPanel, columns.value))

/** Pages with an explanation (finished, unfinished or being generated). */
const presentations = computed(() => {
  const current = snapshot.value, documentId = current.workspace.documentId
  const generating = new Set(Object.keys(current.explainPhases).map(Number))
  const pages = new Set(current.messages
    .filter(item => item.kind === 'explain' && item.role === 'assistant' && item.documentId === documentId)
    .map(item => item.pageNumber))
  for (const page of generating) pages.add(page)
  const map = new Map()
  for (const page of pages) {
    const { formal, draft } = pageExplanation(current.messages, documentId, page)
    const busy = generating.has(page)
    if (formal || draft || busy) map.set(page, { formal, draft, busy })
  }
  return map
})
const explainedPages = computed(() => new Set(presentations.value.keys()))

// ── Markdown: heading sections instead of pages ─────────────────────────
/** The Markdown document (its sections are the "pages"), or null for PDF / PPT / Word. */
const markdown = computed(() => (props.app.document.kind === 'md' ? props.app.document.office ?? null : null))
const headingDepth = computed(() => readingSettings(appSettings.value).markdownHeadingDepth)
/** The deepest section at the preview's focus point (the focused page is its heading unit at the configured depth). */
const rawPage = ref(props.app.controller.getSnapshot().workspace.currentPage)
/** 「第 n 页」, or for Markdown the section's heading. */
function pageLabel(page) {
  if (!markdown.value) return t('chat.pageBadge', { page })
  return markdown.value.title(page) || t('explanation.preamble')
}
provide(PAGE_LABEL, pageLabel)
provide(PAGE_COUNT, computed(() => workspace.value.totalPages))
/**
 * The unit the explanation column shows: the focused page; for Markdown, when the focused heading has no explanation
 * yet, one made earlier at another heading depth for the same spot (a deeper or an enclosing heading) is shown.
 */
const shownPage = computed(() => {
  const focused = workspace.value.currentPage
  if (!markdown.value || presentations.value.has(focused)) return focused
  return markdown.value.chain(rawPage.value).find(page => presentations.value.has(page)) ?? focused
})
/** The explanation column's page list: explained pages read normally, the others are greyed. Markdown lists its
 * headings at the configured depth (indented by level) and every heading that has an explanation. */
const explanationPages = computed(() => {
  const doc = markdown.value
  const pages = Array.from({ length: workspace.value.totalPages }, (_, index) => index + 1)
    .filter(page => !doc || doc.focusUnit(page, headingDepth.value) === page || presentations.value.has(page))
  const levels = doc ? pages.map(page => doc.level(page)).filter(Boolean) : []
  const top = levels.length ? Math.min(...levels) : 1
  return pages.map((page) => {
    const presentation = presentations.value.get(page)
    return {
      page,
      label: doc ? pageLabel(page) : t('explanation.pageLabel', { page }),
      state: presentation?.busy ? 'busy' : presentation ? 'done' : 'none',
      ...(doc && doc.level(page) ? { indent: doc.level(page) - top } : {}),
    }
  })
})

function onExplain(page) {
  void controller.explainPage(page)
  if (props.app.explanationPanel.collapsed) props.coordinator.setExplanationPanel({ collapsed: false })
}

// ── Quotes ───────────────────────────────────────────────────────────────
const selection = useQuoteSelection(root, {
  onQuote: addQuote,
  onPreview: (quote) => { draftQuote.value = quote },
  enabled: () => columns.value.chat && !editSubmitting.value,
})

/** Adds a pending quote; past the 「设置 → 对话」 limit the oldest ones make room. */
function addQuote(quote) {
  if (editSubmitting.value || activeQuotes.value.some(item => sameQuote(item, quote))) return
  const next = [...activeQuotes.value, quote]
  const limit = chatLimits.value.maxQuotes
  if (next.length > limit) {
    next.splice(0, next.length - limit)
    message.info(t('chat.quoteLimit', { count: limit }))
  }
  activeQuotes.value = next
  if (props.app.chatPanel.collapsed) props.coordinator.setChatPanel({ collapsed: false })
}

function removeQuote(quote) {
  if (!editSubmitting.value) activeQuotes.value = activeQuotes.value.filter(item => item.id !== quote.id)
}

/**
 * Only the pending quotes are painted on their sources: once a question is sent its quotes stop showing as
 * selected (their chips above the bubble still reveal and flash the source).
 * Pages render lazily and the explanation panel follows the focused page: repaint whenever either changes.
 */
watch([activeQuotes, renderTick, () => workspace.value.currentPage, () => presentations.value.get(workspace.value.currentPage)], () => {
  paintHighlight(QUOTE_HIGHLIGHT, root.value ? activeQuotes.value.map(quote => resolveQuote(root.value, quote)) : [])
}, { flush: 'post', deep: true })

// One yellow pulse; a pending quote's highlight underneath stays.
function flash(range) {
  clearTimeout(flashTimer)
  paintHighlight(FLASH_HIGHLIGHT, [range], 1)
  flashTimer = setTimeout(() => paintHighlight(FLASH_HIGHLIGHT, []), 900)
}

/** Bring a quote's source into view and flash it: a page in the preview, that page's explanation, or a chat answer. */
async function revealQuote(quote) {
  let range = null
  if (quote.kind === 'explanation') {
    await preview.value?.revealPage(quote.page)
    if (props.app.explanationPanel.collapsed) props.coordinator.setExplanationPanel({ collapsed: false })
    await nextTick()
    range = await explanation.value?.revealQuote(quote) ?? null
  } else if (quote.kind === 'answer') {
    if (props.app.chatPanel.collapsed) props.coordinator.setChatPanel({ collapsed: false })
    await nextTick()
    range = chat.value?.revealQuote(quote) ?? null
  } else {
    range = await preview.value?.revealQuote(quote) ?? null
  }
  if (range) flash(range)
  else message.warning(t('chat.quoteMissing'))
}

function revealPage(page) { void preview.value?.revealPage(page) }

// ── Screenshots (desktop app) ────────────────────────────────────────────
const capture = desktopCapture()
/** 「设置 → 对话」: courseware range sent with a question, screenshot and quote limits. */
const chatLimits = computed(() => chatSettings(appSettings.value))
/** Screenshots uploaded for the next question: [{ id, url }]. */
const screenshots = ref([])
const screenshotActive = ref(false)
let captureTarget = null
const activeScreenshots = computed({
  get: () => editDraft.value?.screenshots ?? screenshots.value,
  set: value => { if (editDraft.value) editDraft.value.screenshots = value; else screenshots.value = value },
})
/** Capturing or uploading a screenshot (the composer button spins). */
const capturing = ref(false)
let disposed = false
const captureBlocked = computed(() => {
  if (!questionAcceptsImages(appSettings.value)) return t('chat.screenshotNoImageInput')
  if (activeScreenshots.value.length >= chatLimits.value.maxScreenshots) return t('chat.screenshotLimit', { count: chatLimits.value.maxScreenshots })
  return ''
})

function openScreenshot() {
  if (!capture || disabled.value || editSubmitting.value || captureBlocked.value || capturing.value) return
  // A pending 「引用」 button or selection would sit on top of the frame.
  selection.dismiss()
  window.getSelection()?.removeAllRanges()
  captureTarget = { draft: editDraft.value, conversationId: snapshot.value.conversationId }
  screenshotActive.value = true
}

/** The overlay has hidden itself: capture the framed part of the window, close it, then upload the image. */
async function onScreenshotConfirm(rect) {
  const sessionId = props.app.activeSessionId
  const target = captureTarget
  capturing.value = true
  let image = null
  try {
    image = await capture(rect)
  } catch {
    message.error(t('chat.screenshotFailed'))
  }
  screenshotActive.value = false
  try {
    if (!image) return
    const attachment = await apiUploadAttachment(sessionId, new Blob([image.data], { type: image.mediaType }))
    if (disposed || editDraft.value !== target?.draft || snapshot.value.conversationId !== target?.conversationId) {
      discardScreenshot(sessionId, attachment.id)
      return
    }
    activeScreenshots.value = [...activeScreenshots.value, { id: attachment.id, url: attachmentUrl(sessionId, attachment.id) }]
    if (props.app.chatPanel.collapsed) props.coordinator.setChatPanel({ collapsed: false })
  } catch (error) {
    if (!disposed) message.error(error.message)
  } finally {
    capturing.value = false
  }
}

// Deleting an unsent screenshot is housekeeping: whatever fails here is removed by the server's start-up sweep.
function discardScreenshot(sessionId, id) {
  apiDeleteAttachment(sessionId, id).catch(() => {})
}

function removeScreenshot(item) {
  if (editSubmitting.value) return
  activeScreenshots.value = activeScreenshots.value.filter(entry => entry.id !== item.id)
  // Removing a sent screenshot only detaches it from this draft; the original branch still owns its file.
  if (!item.persisted) discardScreenshot(props.app.activeSessionId, item.id)
}

// ── Chat ─────────────────────────────────────────────────────────────────
function onSend(text) {
  if (editDraft.value || snapshot.value.phases.question !== 'idle') return
  const { pagesBefore: before, pagesAfter: after } = chatLimits.value
  void controller.send(text, 'question', {
    quotes: quotes.value, attachments: screenshots.value.map(item => item.id), range: { before, after },
  })
  // send() publishes synchronously once it accepts the question; only then are the quotes and screenshots consumed.
  const accepted = controller.getSnapshot()
  if (accepted.phases.question !== 'idle') {
    quotes.value = []
    screenshots.value = []
  }
}

function startEditQuestion(messageId) {
  if (disabled.value || snapshot.value.phases.question !== 'idle' || editSubmitting.value) return
  const original = conversationMessages.value.find(item => item.id === messageId && item.role === 'user')
  if (!original) return
  cancelEditQuestion()
  const { conversationId } = snapshot.value
  editDrafts.value.set(conversationId, {
    messageId, conversationId, text: original.content, submitting: false,
    quotes: [...(original.quotes ?? [])],
    screenshots: (original.attachments ?? []).map(id => ({ id, url: attachmentUrl(props.app.activeSessionId, id), persisted: true })),
  })
}

function discardEditDraft(draft) {
  for (const item of draft.screenshots) if (!item.persisted) discardScreenshot(props.app.activeSessionId, item.id)
  editDrafts.value.delete(draft.conversationId)
}

function cancelEditQuestion() {
  if (editSubmitting.value) return
  if (editDraft.value) discardEditDraft(editDraft.value)
  draftQuote.value = null
  selection.dismiss()
}

async function onEditQuestion(messageId, text) {
  const draft = editDraft.value
  if (!draft || draft.messageId !== messageId || editSubmitting.value || capturing.value) return
  const { pagesBefore: before, pagesAfter: after } = chatLimits.value
  draft.submitting = true
  try {
    await controller.editQuestion(messageId, text, {
      range: { before, after }, quotes: draft.quotes, attachments: draft.screenshots.map(item => item.id),
      onAccepted: () => {
        // The new branch now owns these screenshots. Do not run cancellation's orphan cleanup.
        editDrafts.value.delete(draft.conversationId)
        if (snapshot.value.conversationId !== draft.conversationId) return
        draftQuote.value = null
        selection.dismiss()
      },
    })
  } finally {
    if (editDrafts.value.get(draft.conversationId) === draft) {
      draft.submitting = false
      if (disposed || !controller.conversation(draft.conversationId)) discardEditDraft(draft)
    }
  }
}

watch(() => snapshot.value.conversationId, (_, previous) => {
  const draft = editDrafts.value.get(previous)
  if (!draft) return
  if (!draft.submitting) discardEditDraft(draft)
  draftQuote.value = null
  selection.dismiss()
})
watch(conversationMessages, messages => {
  const draft = editDraft.value
  if (draft && !messages.some(item => item.id === draft.messageId)) cancelEditQuestion()
})
watch(() => snapshot.value.conversations, conversations => {
  for (const draft of editDrafts.value.values()) {
    if (!draft.submitting && !conversations.some(item => item.id === draft.conversationId)) discardEditDraft(draft)
  }
})

// ── Conversations (the chat column's tabs) ───────────────────────────────
/** One tab per conversation, titled by its first question; `used` tabs ask before closing. */
const conversationTabs = computed(() => {
  const { conversations, messages, questionPhases } = snapshot.value
  const firstQuestions = new Map()
  for (const message of messages) {
    if (message.role === 'user' && message.conversationId && !firstQuestions.has(message.conversationId)) {
      firstQuestions.set(message.conversationId, message.content)
    }
  }
  return conversations.map((conversation) => {
    const question = firstQuestions.get(conversation.id)
    return {
      id: conversation.id,
      title: question ? question.replace(/\s+/g, ' ').trim().slice(0, 80) : t('chat.newConversation'),
      used: question !== undefined,
      generating: Object.hasOwn(questionPhases, conversation.id) && questionPhases[conversation.id] !== 'switching',
    }
  })
})

async function onCreateConversation() {
  await controller.createConversation()
  chat.value?.focus()
}

async function onChatToggled(collapsed) {
  if (collapsed) return
  await nextTick()
  chat.value?.focus()
}

async function openDirectory() {
  if (!columns.value.explanation) return
  if (props.app.explanationPanel.collapsed) {
    props.coordinator.setExplanationPanel({ collapsed: false })
    await nextTick()
  }
  explanation.value?.openDirectory()
}

function explainCurrent() {
  const page = workspace.value.currentPage
  const existing = presentations.value.get(page)
  // Regeneration is an explicit action in the page list, not a side effect of showing an existing explanation.
  if (!existing?.busy && !existing?.formal && !props.app.document.missing) onExplain(page)
  else if (props.app.explanationPanel.collapsed) props.coordinator.setExplanationPanel({ collapsed: false })
}

async function revealChat(perform) {
  if (props.app.chatPanel.collapsed) {
    props.coordinator.setChatPanel({ collapsed: false })
    await nextTick()
  }
  if (!disposed) perform()
}
function switchChat(step) {
  const { conversations, conversationId } = snapshot.value
  const tab = adjacentTab(conversations, conversationId, step)
  if (tab) controller.selectConversation(tab.id)
}

useShortcuts({
  explanationPanel: () => explanationPanel.value.toggle(!props.app.explanationPanel.collapsed),
  directory: openDirectory,
  explain: explainCurrent,
}, () => !disabled.value && columns.value.explanation)

useShortcuts({
  chatPanel: () => chatPanel.value.toggle(!props.app.chatPanel.collapsed),
  focus: () => revealChat(() => chat.value?.focus()),
  bottom: () => revealChat(() => chat.value?.jumpToBottom()),
  newChat: () => revealChat(onCreateConversation),
  nextChat: () => revealChat(() => switchChat(1)),
  previousChat: () => revealChat(() => switchChat(-1)),
  quote: selection.quoteCurrent,
  capture: () => {
    if (captureBlocked.value) message.info(captureBlocked.value)
    else openScreenshot()
  },
  stop: () => controller.stop('question'),
}, action => action === 'stop' ? asking.value : columns.value.chat && !disabled.value && !editSubmitting.value)

onMounted(() => {
  const measure = () => {
    areaWidth.value = root.value?.clientWidth ?? 0
    // Columns moved: the 「引用」 button no longer sits next to its text.
    selection.dismiss()
  }
  measure()
  observer = new ResizeObserver(measure)
  observer.observe(root.value)
  if (!props.app.document.missing) void translator.check()
})
onBeforeUnmount(() => {
  unregisterDocumentTasks()
  disposed = true
  for (const draft of editDrafts.value.values()) if (!draft.submitting) discardEditDraft(draft)
  for (const item of screenshots.value) discardScreenshot(props.app.activeSessionId, item.id)
  observer?.disconnect()
  clearTimeout(flashTimer)
  translator.destroy()
  paintHighlight(QUOTE_HIGHLIGHT, [])
  paintHighlight(FLASH_HIGHLIGHT, [])
})
</script>

<style scoped>
.learning-area {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}
/* 「引用」 beside a finished selection (learning-area coordinates). */
.quote-action {
  position: absolute;
  z-index: 40;
  animation: quote-action-in 120ms ease-out both;
}
.quote-action .n-button { box-shadow: var(--nw-shadow-raised); }
@keyframes quote-action-in { from { opacity: 0; transform: translateX(6px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .quote-action { animation: none; }
}
</style>
