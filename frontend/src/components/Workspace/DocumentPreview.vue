<!--
  File preview (middle column of the learning area). The whole lecture is one
  scrolling column of pages, centred; the wheel or a two-finger swipe scrolls
  it, Ctrl/⌘ + wheel or a pinch zooms about the pointer (20%–400%). 100% is the
  width that fills the preview when the session opens; afterwards resizing or
  collapsing the side columns (or the window) never changes the page size — the
  percentage in the bubble is recomputed against the preview as it is now — and
  clicking the percentage fits the pages to the current width again. Text on
  pages stays selectable (LearningArea turns a finished selection into a quote).

  Focus: the page nearest the vertical centre of the preview is focused
  automatically; clicking a page pins focus to it, clicking the margin (or the
  centred page) returns to automatic focus. The focused page is what the
  explanation column shows and what questions are about. Hovering a page without
  an explanation offers 「讲解本页」 at its top-right corner. The preview opens on
  the page the session was left on and keeps the spot in view while its width
  changes (window resize, side columns, zoom).

  「一键翻译」 (only with a `translator`): the floating button at the bottom-right
  shows / hides the translation. With 「展示原文」 the pages are laid out in two
  columns — the original on the left, the translation on the right, each half the
  100% width — otherwise the translation takes the original's place. Only pages
  near the view are translated; a page being translated or whose translation
  failed shows its state at its top-left corner.
-->
<template>
  <section class="doc-preview-pane" :aria-label="t('preview.areaLabel')">
    <div
      ref="host"
      class="doc-preview"
      data-testid="document-preview"
      :data-ready="ready"
      :data-zoom="zoom"
      :data-focused-page="focusedPage || undefined"
      @scroll.passive="onScroll"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerleave="onPointerLeave"
      @deckrush-anchor="onDocumentAnchor"
    >
      <div v-if="size.width" class="doc-preview-content" :style="contentStyle">
        <template v-if="document.kind === 'pdf'">
          <PdfPage
            v-for="(box, index) in pages"
            :key="index"
            :pdf="document.pdf"
            :reader="pdfReader"
            :page-number="index + 1"
            :box="box"
            :density="density"
            :scroll-root="host"
            :translation="translating && !paired ? pageTranslation(index + 1) : null"
            @rendered="emit('rendered')"
          />
          <template v-if="paired">
            <PdfPage
              v-for="(box, index) in twins"
              :key="`translation-${index}`"
              class="is-translation"
              :pdf="document.pdf"
              :reader="pdfReader"
              :page-number="index + 1"
              :box="box"
              :density="density"
              :scroll-root="host"
              :text-layer="false"
              :translation="pageTranslation(index + 1)"
            />
          </template>
        </template>
        <template v-else>
          <OfficeFrame
            :office="document.office"
            :page-width="pageWidth"
            :left="columnLeft"
            :top="columnTop"
            :hidden="translating && !paired && !!translationState?.view"
            @layout="(next) => { natural = next }"
            @rendered="emit('rendered')"
          />
          <OfficeTranslationFrame
            v-if="translating && translationState?.view && natural?.width"
            :view="translationState.view"
            :scale="pageWidth / natural.width"
            :left="paired ? columnLeft + pageWidth + COLUMN_GAP : columnLeft"
            :top="columnTop"
          />
        </template>
        <div
          v-for="item in translationMarks"
          :key="item.page"
          class="doc-translation-state"
          :class="`is-${item.status}`"
          data-preview-control
          data-testid="translation-state"
          :data-page="item.page"
          :style="item.style"
        >
          <template v-if="item.status === 'loading'">
            <n-spin :size="12" />
            <span>{{ t('translation.pageLoading') }}</span>
          </template>
          <template v-else>
            <n-icon :component="AlertCircleOutline" />
            <span class="doc-translation-error">{{ item.error || t('translation.failed') }}</span>
            <n-button text size="tiny" type="primary" data-testid="translation-retry" @click="translator.retry(item.page)">
              {{ t('translation.retry') }}
            </n-button>
          </template>
        </div>
        <div
          v-if="focusBox"
          class="doc-focus-ring"
          :class="{ 'is-moving': ringMoving }"
          data-testid="page-focus"
          :data-page="focusedPage"
          :data-mode="revealing ? 'auto' : focus.mode"
          :style="focusBox"
          aria-hidden="true"
        />
        <div v-if="explainSlot" class="doc-explain-slot" data-preview-control :style="explainSlot.style">
          <n-button
            size="small"
            type="primary"
            data-testid="explain-page"
            :data-tooltip="t(markdown ? 'preview.explainSection' : 'preview.explainPage')"
            :data-shortcut="explainSlot.page === focusedPage ? 'explain' : undefined"
            :disabled="disabled"
            @click="explain(explainSlot.page)"
          >
            <template #icon><n-icon :component="SparklesOutline" /></template>
            {{ t(markdown ? 'preview.explainSection' : 'preview.explainPage') }}
          </n-button>
        </div>
      </div>
      <p v-if="loadError" class="doc-preview-loading" role="alert">{{ loadError }}</p>
      <div v-else-if="!ready" class="doc-preview-loading" role="status"><n-spin :size="28" /></div>
    </div>
    <div class="doc-zoom-bubble" data-preview-control :style="{ '--preview-width': `${size.width}px` }">
      <template v-if="ready">
        <DocumentNavigation :reader="pdfReader" :document="document" :current="rawPage" :file-name="workspace.fileName"
          :preview-width="size.width" @navigate="navigateOutline" />
        <DocumentFind ref="findBar" :document="document" :host="host" :current="rawPage" :reveal-page="revealPage"
          @match="revealMatch" @searching="finding = $event" />
      </template>
      <n-button
        text
        size="small"
        class="doc-zoom-reset"
        data-testid="document-zoom"
        data-shortcut="fit"
        :data-tooltip="t('preview.resetZoom')"
        :disabled="!ready"
        @click="fitToWidth"
      >{{ zoomLabel }}</n-button>
      <template v-if="pdfReader?.canBack || pdfReader?.canForward">
        <n-button v-for="step in [-1, 1]" :key="step" text size="small" :disabled="step < 0 ? !pdfReader.canBack : !pdfReader.canForward"
          :data-testid="step < 0 ? 'pdf-back' : 'pdf-forward'" :aria-label="t(step < 0 ? 'pdf.back' : 'pdf.forward')" data-tooltip
          @click="pdfReader.history(step)">
          <template #icon><n-icon :component="step < 0 ? ArrowBackOutline : ArrowForwardOutline" /></template>
        </n-button>
      </template>
    </div>
    <div
      v-if="ready && pages.length && !markdown"
      class="doc-page-bubble"
      data-preview-control
      data-testid="page-indicator"
      :aria-label="t('preview.pageIndicator')"
    >
      <n-input
        v-if="pageEditing"
        ref="pageInput"
        v-model:value="pageDraft"
        size="tiny"
        class="doc-page-input"
        data-testid="page-indicator-input"
        :style="{ width: pageFieldWidth }"
        :aria-label="t('preview.pageInput')"
        :allow-input="value => pageLabels.length ? true : /^\d{0,5}$/.test(value)"
        @keydown.enter.prevent="commitPageJump"
        @keydown.esc.prevent="pageEditing = false"
        @blur="pageEditing = false"
      />
      <n-button
        v-else
        text
        size="small"
        class="doc-page-current"
        data-testid="page-indicator-current"
        data-shortcut="jump"
        :style="{ width: pageFieldWidth }"
        :data-tooltip="t(pageLabels.length ? 'pdf.jump' : 'preview.pageJump')"
        @click="startPageEdit"
      >{{ focusedPage || 1 }}</n-button>
      <span class="doc-page-total" data-testid="page-indicator-total">/ {{ pages.length }}</span>
      <span v-if="printedLabel && printedLabel !== String(focusedPage)" class="doc-page-label" data-testid="pdf-page-label"
        :data-tooltip="printedLabel">· {{ printedLabel }}</span>
    </div>
    <TranslationControl
      v-if="translator && translationState && translation"
      :available="translationState.available"
      :enabled="translationState.enabled"
      :busy="translationState.busy"
      :settings="translation"
      @toggle="toggleTranslation"
      @change="(patch) => emit('translation-settings', patch)"
    />
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NIcon, NInput, NSpin } from 'naive-ui'
import { AlertCircleOutline, ArrowBackOutline, ArrowForwardOutline, SparklesOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { useExternalStore } from '@/composables/useExternalStore.js'
import { useShortcuts } from '@/composables/useShortcuts.js'
import {
  anchorAt, anchorPoint, centerPage, clamp, clampZoom, COLUMN_GAP, fitWidth, pageAt, pageBandAt, pageRows, pageWidthAt,
  pairColumn, pairedBase, placeColumn, revealTop, scaleColumn, SIDE_PADDING, stackPages, TOP_PADDING, zoomPercent,
} from '@/lib/layout/preview.js'
import { pdfPageRatios } from '@/lib/pdf/layout.js'
import { destinationScroll, destinationView, pageFromInput } from '@/lib/pdf/navigation.js'
import { usePdfReader } from '@/composables/usePdfReader.js'
import DocumentNavigation from './DocumentNavigation.vue'
import DocumentFind from './DocumentFind.vue'
import { resolveQuote } from '@/lib/learning/quotes.js'
import PdfPage from './PdfPage.vue'
import OfficeFrame from './OfficeFrame.vue'
import OfficeTranslationFrame from './OfficeTranslationFrame.vue'
import TranslationControl from './TranslationControl.vue'

const props = defineProps({
  workspace: { type: Object, required: true },
  document: { type: Object, required: true },
  /** Pages that have (or are generating) an explanation: no 「讲解本页」 on hover. */
  explained: { type: Set, default: () => new Set() },
  disabled: { type: Boolean, default: false },
  /** The explanation column is shown (「设置 → 阅读」): otherwise there is no 「讲解本页」 on hover. */
  explainable: { type: Boolean, default: true },
  /** Markdown documents: focus and explanations follow headings down to this level (「设置 → 阅读」). */
  headingDepth: { type: Number, default: 3 },
  /** 「一键翻译」（lib/translation/translator.js 的 PreviewTranslator）；没有时不提供翻译。 */
  translator: { type: Object, default: null },
  /** 翻译设置 { showOriginal, sourceLanguage, targetLanguage }。 */
  translation: { type: Object, default: null },
})
const emit = defineEmits(['explain', 'focus', 'locate', 'rendered', 'translation-settings', 'directory'])

const host = ref(null)
const size = ref({ width: 0, height: 0 })
const scroll = ref({ left: 0, top: 0 })
const zoom = ref(1)
/** The 100% page width, fixed once the preview opens (or the percentage is clicked); 0 until then. */
const fixedBase = ref(0)
const natural = ref(null)
const loadError = ref('')
const focus = ref({ mode: 'auto', page: 0 })
/** Page being scrolled to: it stays focused while the scroll animates past other pages. */
const revealing = ref(0)
/** The preview opened on the session's page; focus is reported only from then on. */
const restored = ref(false)
const hoverPage = ref(0)
const pageInput = ref(null)
const findBar = ref(null)
const finding = ref(false)
const pdfReader = props.document.kind === 'pdf' ? usePdfReader(props.document.pdf, {
  position: pdfPosition, visit: visitPdf, jump: startPageEdit, find: () => findBar.value?.open(),
}) : null
const density = Math.min(window.devicePixelRatio || 1, 2)
/** Page the session was left on (the component is remounted per session). */
const initialPage = props.workspace.currentPage
/** Host-relative points to keep on the same spot of a page through the next relayout. */
let pivot = null
let tween = null
let tweenDone = null
let pointer = null
let click = null
let resizeObserver = null
let ringTimer = null

// ── 「一键翻译」 state ───────────────────────────────────────────────────
const translationState = useExternalStore(() => props.translator)
const translating = computed(() => !!translationState.value?.enabled)
// Temporarily keep the searchable source visible in translation-only mode without changing the saved preference.
const paired = computed(() => translating.value && (finding.value || !!props.translation?.showOriginal))

// ── Layout ───────────────────────────────────────────────────────────────
/** Before opening, 100% follows the preview width; from then on the page size ignores the preview width. */
const base = computed(() => fixedBase.value || (size.value.width ? fitWidth(size.value.width) : 0))
/** Two columns share the 100% width; switching between one and two columns rescales the pages. */
const pageWidth = computed(() => (base.value ? pageWidthAt(paired.value ? pairedBase(base.value) : base.value, zoom.value) : 0))
const column = computed(() => {
  if (!pageWidth.value || !natural.value) return null
  const single = props.document.kind === 'pdf' ? stackPages(natural.value.ratios, pageWidth.value) : scaleColumn(natural.value, pageWidth.value)
  return paired.value ? pairColumn(single) : single
})
const placed = computed(() => (column.value ? placeColumn(column.value, size.value) : null))
const pages = computed(() => placed.value?.pages ?? [])
/** The translation column's pages (two columns only). */
const twins = computed(() => placed.value?.twins ?? null)
/** Hover, click and the focus ring cover the whole row (original and translation). */
const rows = computed(() => pageRows(pages.value, twins.value))
const columnLeft = computed(() => placed.value?.left ?? Math.max(SIDE_PADDING, (size.value.width - pageWidth.value) / 2))
const columnTop = computed(() => placed.value?.top ?? TOP_PADDING)
const ready = computed(() => !!placed.value && restored.value)
const contentStyle = computed(() => (placed.value
  ? { width: `${placed.value.width}px`, height: `${placed.value.height}px` }
  : { width: '100%', height: '100%' }))
/** 百分比按「预览区此刻的宽度」算：区域变大变小只改这个数字，页面大小不变。 */
const zoomLabel = computed(() => `${zoomPercent(pageWidth.value, size.value.width, paired.value)}%`)

// ── Focus ────────────────────────────────────────────────────────────────
// Markdown has no pages: its heading sections are laid out like pages, and a position belongs to the nearest
// heading at or above the configured level (the section group that heading spans is focused and explained).
const markdown = computed(() => (props.document.kind === 'md' ? props.document.office : null))
const unitOf = page => (markdown.value && page ? markdown.value.focusUnit(page, props.headingDepth) : page)
/** The focus ring's box for a page: for Markdown, every section of the heading's explanation unit. */
function groupBox(page) {
  const first = rows.value[page - 1]
  if (!markdown.value || !first) return first ?? null
  const last = rows.value[markdown.value.unitEnd(page, props.headingDepth) - 1] ?? first
  return { left: first.left, top: first.top, width: first.width, height: last.top + last.height - first.top }
}
const autoPage = computed(() => {
  if (!ready.value) return 0
  // Markdown sections vary a lot in height: the one under the middle of the view, not the nearest centre.
  return (markdown.value && pageBandAt(pages.value, scroll.value.top + size.value.height / 2))
    || centerPage(pages.value, scroll.value.top, size.value.height)
})
/** The page (Markdown: the deepest section) at the focus point. */
const rawPage = computed(() => {
  if (!ready.value) return 0
  if (revealing.value) return revealing.value
  return focus.value.mode === 'auto' ? autoPage.value : focus.value.page
})
const focusedPage = computed(() => unitOf(rawPage.value))
watch(rawPage, (page) => { if (page) emit('locate', page) })
const focusBox = computed(() => {
  const box = groupBox(focusedPage.value)
  return box ? { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` } : null
})
/** The ring glides to a newly focused page but follows its page exactly while the layout changes. */
const ringMoving = ref(false)
watch(focusedPage, (page) => {
  if (!page) return
  emit('focus', page)
  ringMoving.value = true
  clearTimeout(ringTimer)
  ringTimer = setTimeout(() => { ringMoving.value = false }, 240)
})

// ── Page indicator (bottom-left): 「n / all」, click n to type a page and press Enter to jump ──
const pageEditing = ref(false)
const pageDraft = ref('')
/** 页码与输入框同宽（按总页数位数），点击切换成输入框时气泡宽度不变。 */
const pageLabels = computed(() => pdfReader?.labels ?? [])
const printedLabel = computed(() => pageLabels.value[focusedPage.value - 1])
const pageFieldWidth = computed(() => `calc(${pageLabels.value.length ? 6 : String(pages.value.length).length}ch + 12px)`)
async function startPageEdit() {
  pageDraft.value = String(focusedPage.value || 1)
  pageEditing.value = true
  await nextTick()
  pageInput.value?.focus()
  pageInput.value?.select()
}
function commitPageJump() {
  const page = pageFromInput(pageDraft.value, pageLabels.value, pages.value.length)
  pageEditing.value = false
  if (!page) return
  if (pdfReader) void pdfReader.navigate({ page })
  else void revealPage(page)
}

// ── 「讲解本页」 at the top-right corner of the hovered page ───────────────
// It slides down with the view while the top of a tall page is scrolled away, so it stays visible.
const explainSlot = computed(() => {
  const page = unitOf(hoverPage.value)
  const box = groupBox(page)
  if (!box || !props.explainable || props.explained.has(page)) return null
  const top = clamp(scroll.value.top + 12, box.top + 12, box.top + box.height - 44)
  return { page, style: { left: `${box.left + box.width - 12}px`, top: `${top}px` } }
})

// ── 「一键翻译」: pages near the view, page states ──────────────────────────
/** Validated blocks remain visible while the page is incomplete or retrying. */
function pageTranslation(page) {
  const state = translationState.value?.pages.get(page)
  return state?.texts ? state : null
}

/** Pages to translate: the visible ones and two more on each side, nearest the focused page first. */
const nearbyPages = computed(() => {
  if (!translating.value || !ready.value) return ''
  const top = scroll.value.top, bottom = top + size.value.height
  const visible = pages.value.flatMap((box, index) => (box.top < bottom && box.top + box.height > top ? [index + 1] : []))
  if (!visible.length) return ''
  const first = Math.max(1, visible[0] - 2), last = Math.min(pages.value.length, visible.at(-1) + 2)
  const centre = focusedPage.value || visible[0]
  return Array.from({ length: last - first + 1 }, (_, index) => first + index)
    .sort((a, b) => Math.abs(a - centre) - Math.abs(b - centre) || a - b).join(',')
})
// Pages only passed by while scrolling are not translated: wait until the view rests for a moment.
let translateTimer = null
watch([nearbyPages, () => translationState.value?.pages.size === 0], ([list, empty], [previous]) => {
  // Restart after a language/filter reset, not when the request itself fills the queue.
  if (list === previous && !empty) return
  clearTimeout(translateTimer)
  if (!list) return
  translateTimer = setTimeout(() => props.translator?.request(list.split(',').map(Number)), 250)
})

/** 「翻译中…」 / failure marks at the top-left of the translated page (sliding down with the view like 「讲解本页」). */
const translationMarks = computed(() => {
  if (!translating.value) return []
  const boxes = twins.value ?? pages.value
  const marks = []
  for (const [page, state] of translationState.value.pages) {
    const box = boxes[page - 1]
    if (!box || state.status === 'done') continue
    const top = clamp(scroll.value.top + 12, box.top + 12, box.top + box.height - 40)
    marks.push({ page, status: state.status, error: state.error, style: { left: `${box.left + 12}px`, top: `${top}px`, maxWidth: `${Math.max(120, box.width - 24)}px` } })
  }
  return marks
})

function explain(page) {
  // The explanation panel shows the focused page: focus the page being explained.
  focus.value = page === unitOf(autoPage.value) ? { mode: 'auto', page: 0 } : { mode: 'manual', page }
  emit('explain', page)
}

// ── Scrolling ────────────────────────────────────────────────────────────
function onScroll() {
  const element = host.value
  if (!element) return
  // An exact PDF coordinate near the foot of a page can leave the next page nearer the centre.
  // Keep the destination focused until the reader scrolls again, without pinning it permanently.
  if (focus.value.mode === 'destination' && element.scrollTop !== scroll.value.top) focus.value = { mode: 'auto', page: 0 }
  scroll.value = { left: element.scrollLeft, top: element.scrollTop }
  if (pointer) updateHover(pointer)
}

function setScroll(left, top) {
  const element = host.value
  element.scrollLeft = left
  element.scrollTop = top
  scroll.value = { left: element.scrollLeft, top: element.scrollTop }
}

function stopTween() {
  if (tween !== null) cancelAnimationFrame(tween)
  tween = null
  tweenDone?.(false)
  tweenDone = null
}

/** Scrolls smoothly (280ms ease-out, instant with reduced motion); resolves false when interrupted. */
function animateScroll(left, top) {
  stopTween()
  const element = host.value
  const to = {
    left: clamp(left, 0, Math.max(0, element.scrollWidth - element.clientWidth)),
    top: clamp(top, 0, Math.max(0, element.scrollHeight - element.clientHeight)),
  }
  const from = { ...scroll.value }
  const duration = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 280
  const started = performance.now()
  return new Promise((resolve) => {
    tweenDone = resolve
    const step = (now) => {
      const progress = duration ? Math.min(1, (now - started) / duration) : 1
      const eased = 1 - (1 - progress) ** 3
      setScroll(from.left + (to.left - from.left) * eased, from.top + (to.top - from.top) * eased)
      if (progress < 1) {
        tween = requestAnimationFrame(step)
        return
      }
      tween = null
      tweenDone = null
      resolve(true)
    }
    tween = requestAnimationFrame(step)
  })
}

// Opening: scroll to the session's page. Afterwards every relayout keeps the spot under the pivot
// (the view centre, or the pointer while zooming) on the same place of its page. During a run of
// relayouts (a side panel sliding, a pinch) the anchor measured first is reused while nobody scrolled
// and the pivot stays put, so per-frame rounding does not add up into drift.
let held = null
watch(placed, (next, previous) => {
  const shift = pivot
  pivot = null
  if (!next || !host.value) return
  if (!restored.value) {
    const box = next.pages[clamp(initialPage, 1, next.pages.length) - 1]
    if (box) setScroll(0, revealTop(box, size.value.height))
    fixedBase.value = base.value
    restored.value = true
    return
  }
  if (!previous || tween !== null) return
  const from = shift?.from ?? { x: size.value.width / 2, y: size.value.height / 2 }
  const to = shift?.to ?? from
  const reuse = held && held.left === scroll.value.left && held.top === scroll.value.top
    && held.to.x === from.x && held.to.y === from.y
  const pointX = scroll.value.left + from.x
  const inTranslation = reuse ? held.inTranslation : previous.twins && pointX >= previous.twins[0]?.left
  const anchor = reuse ? held.anchor : anchorAt(inTranslation ? previous.twins : previous.pages, { x: pointX, y: scroll.value.top + from.y })
  const point = anchorPoint(inTranslation && next.twins ? next.twins : next.pages, anchor)
  if (!point) return
  setScroll(point.x - to.x, point.y - to.y)
  if (pointer) updateHover(pointer)
  held = { anchor, inTranslation, to, left: scroll.value.left, top: scroll.value.top }
}, { flush: 'post' })

function measure() {
  const element = host.value
  if (!element) return
  const next = { width: element.clientWidth, height: element.clientHeight }
  const previous = size.value
  if (next.width === previous.width && next.height === previous.height) return
  if (previous.width) pivot = { from: { x: previous.width / 2, y: previous.height / 2 }, to: { x: next.width / 2, y: next.height / 2 } }
  size.value = next
}

// ── Zoom ─────────────────────────────────────────────────────────────────
function zoomTo(next, point) {
  const target = clampZoom(next)
  if (!ready.value || target === zoom.value) return
  stopTween()
  const at = point ?? { x: size.value.width / 2, y: size.value.height / 2 }
  pivot = { from: at, to: at }
  zoom.value = target
}

/** The percentage button: 100% again, now meaning the width that fills the preview as it is. */
function fitToWidth() {
  if (!ready.value) return
  stopTween()
  const centre = { x: size.value.width / 2, y: size.value.height / 2 }
  pivot = { from: centre, to: centre }
  fixedBase.value = fitWidth(size.value.width)
  zoom.value = 1
}

function toggleTranslation() {
  const state = translationState.value
  if (state?.available === true) props.translator.setEnabled(!state.enabled)
}

function turnPage(step) {
  const page = focusedPage.value
  // Step over the entire Markdown heading group, not its hidden subheadings.
  const end = step > 0 && markdown.value ? markdown.value.unitEnd(page, props.headingDepth) : page
  const target = end + step
  if (target >= 1 && target <= pages.value.length) void revealPage(unitOf(target))
}

useShortcuts({
  jump: () => markdown.value ? emit('directory') : startPageEdit(),
  pdfFind: () => findBar.value?.open(),
  previousPage: () => turnPage(-1),
  nextPage: () => turnPage(1),
  firstPage: () => revealPage(1),
  lastPage: () => revealPage(unitOf(pages.value.length)),
  zoomIn: () => zoomTo((Math.round(zoom.value * 100) + 10) / 100),
  zoomOut: () => zoomTo((Math.round(zoom.value * 100) - 10) / 100),
  fit: fitToWidth,
  translate: toggleTranslation,
}, () => ready.value && !props.disabled)

function hostPoint(event) {
  const rect = host.value.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}
function contentPoint(event) {
  const point = hostPoint(event)
  // Focus or scrollIntoView may have scrolled the page before the next scroll event.
  return { x: point.x + host.value.scrollLeft, y: point.y + host.value.scrollTop }
}

function onWheel(event) {
  pdfReader?.cancel()
  stopTween()
  // A plain wheel scrolls natively; Ctrl/⌘ + wheel (and a trackpad pinch, which arrives as one) zooms.
  if (!(event.ctrlKey || event.metaKey)) return
  event.preventDefault()
  if (!ready.value) return
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.value.height : 1
  const delta = event.deltaY * unit
  zoomTo(zoom.value * Math.exp(-delta * (Math.abs(delta) < 40 ? 0.01 : 0.0025)), hostPoint(event))
}

// Safari reports trackpad pinches as GestureEvents instead of ctrl+wheel.
let gestureZoom = null
function onGestureStart(event) {
  event.preventDefault()
  gestureZoom = ready.value ? zoom.value : null
}
function onGestureChange(event) {
  event.preventDefault()
  if (gestureZoom !== null) zoomTo(gestureZoom * event.scale, hostPoint(event))
}
function onGestureEnd(event) {
  event.preventDefault()
  gestureZoom = null
}
const GESTURES = [['gesturestart', onGestureStart], ['gesturechange', onGestureChange], ['gestureend', onGestureEnd]]

// ── Pointer: hover and click-to-focus (text selection stays native) ─────
function updateHover(client) {
  if (!ready.value || !host.value) {
    hoverPage.value = 0
    return
  }
  const point = contentPoint(client)
  const page = pageBandAt(pages.value, point.y)
  const box = rows.value[page - 1]
  hoverPage.value = box && point.x >= box.left && point.x <= box.left + box.width ? page : 0
}

function onPointerDown(event) {
  pdfReader?.cancel()
  stopTween()
  if (!ready.value || (event.pointerType === 'mouse' && event.button !== 0)) return
  if (event.target.closest?.('[data-preview-control]')) return
  click = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
}

function onPointerMove(event) {
  pointer = { clientX: event.clientX, clientY: event.clientY }
  if (click?.id === event.pointerId && Math.hypot(event.clientX - click.x, event.clientY - click.y) >= 4) click.moved = true
  if (!event.buttons) updateHover(pointer)
}

function onPointerLeave() {
  pointer = null
  hoverPage.value = 0
}

function onWindowPointerUp(event) {
  const active = click
  if (!active || active.id !== event.pointerId) return
  click = null
  if (active.moved || !window.getSelection()?.isCollapsed || !ready.value) return
  const page = unitOf(pageAt(rows.value, contentPoint(event)))
  focus.value = !page || page === unitOf(autoPage.value) ? { mode: 'auto', page: 0 } : { mode: 'manual', page }
}

// ── Reveal (page jumps, chat page labels and quote chips) ───────────────
function pdfPosition() {
  if (!ready.value) return null
  const centre = { x: scroll.value.left + size.value.width / 2, y: scroll.value.top + size.value.height / 2 }
  return {
    page: focusedPage.value, mode: focus.value.mode, anchor: anchorAt(rows.value, centre),
    base: fixedBase.value, zoom: zoom.value,
  }
}

async function visitPdf(entry) {
  if (!ready.value || !host.value) return
  const target = entry.resolved ? destinationView(entry.resolved, {
    size: size.value, base: fixedBase.value, paired: paired.value, zoom: zoom.value,
  }) : entry
  if (!target) return
  const sameZoom = target.zoom == null || target.zoom === zoom.value
  stopTween()
  if (target.base) fixedBase.value = target.base
  if (!sameZoom) zoom.value = target.zoom
  await nextTick()
  if (!host.value) return
  const box = pages.value[target.page - 1]
  const point = anchorPoint(rows.value, target.anchor)
  const { left, top } = point
    ? { left: point.x - size.value.width / 2, top: point.y - size.value.height / 2 }
    : destinationScroll(target, box, size.value, sameZoom ? scroll.value.left : 0)
  await revealPosition(target.page, left, top, target.mode ?? 'destination')
}

/** Scroll a page to the middle of the preview (top-aligned when taller) and focus it. */
async function revealPage(page) {
  const box = markdown.value ? groupBox(page) : pages.value[page - 1]
  if (!ready.value || !box) return false
  pdfReader?.cancel()
  return revealPosition(page, scroll.value.left, revealTop(box, size.value.height), 'auto')
}

function navigateOutline({ page, target }) {
  const box = pages.value[page - 1]
  const element = host.value
  // A Word page may contain several headings. Read the position in the current zoom,
  // not the one that was in effect when the menu was first built.
  const rect = target?.getBoundingClientRect()
  const top = rect ? element.scrollTop + rect.top - element.getBoundingClientRect().top + (rect.height - element.clientHeight) / 2
    : revealTop(box, element.clientHeight)
  return revealPosition(page, 0, top, 'destination')
}

/** Jump directly to the source text without rebuilding the user's quote selection. Keep
 * the real section focused, even if explanation settings group it under an earlier one. */
function revealMatch(page, range) {
  const element = host.value
  const start = range.startContainer.parentElement
  for (let parent = start; parent && parent !== element; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS' && !parent.open) parent.open = true
  }
  const nested = start.closest('pre, table, .katex-display')
  if (nested && nested.scrollWidth > nested.clientWidth) {
    const box = nested.getBoundingClientRect(), hit = range.getClientRects()[0]
    if (hit && box.width && (hit.left < box.left || hit.right > box.right)) {
      nested.scrollLeft += (hit.left - box.left - box.width / 2) * nested.offsetWidth / box.width
    }
  }
  const rect = range.getClientRects()[0]
  if (!rect) return
  const frame = element.getBoundingClientRect()
  const top = element.scrollTop + rect.top + rect.height / 2 - frame.top - element.clientHeight / 2
  const left = rect.left < frame.left || rect.right > frame.left + element.clientWidth
    ? element.scrollLeft + rect.left + Math.min(rect.width, element.clientWidth) / 2 - frame.left - element.clientWidth / 2
    : element.scrollLeft
  pdfReader?.cancel()
  stopTween()
  setScroll(left, top)
  focus.value = autoPage.value === page ? { mode: 'auto', page: 0 } : { mode: 'destination', page }
}

let revealId = 0
async function revealPosition(page, left, top, mode) {
  const id = ++revealId
  focus.value = { mode: 'auto', page: 0 }
  revealing.value = page
  const reached = await animateScroll(left, top)
  if (id !== revealId) return false
  revealing.value = 0
  if (reached && (mode === 'manual' || (mode === 'destination' && autoPage.value !== page))) focus.value = { mode, page }
  return reached
}

/** Markdown `#anchor` links (MarkdownDocument dispatches their target): bring it near the top of the preview. */
async function onDocumentAnchor(event) {
  const target = event.detail?.target
  if (!ready.value || !host.value || !target?.isConnected) return
  // The click that followed the link pinned its own section; the reading position decides again.
  focus.value = { mode: 'auto', page: 0 }
  const dy = target.getBoundingClientRect().top - host.value.getBoundingClientRect().top - 24
  await animateScroll(scroll.value.left, scroll.value.top + dy)
}

async function waitForQuote(quote, timeout = 2500) {
  const started = performance.now()
  while (performance.now() - started < timeout) {
    const range = host.value ? resolveQuote(host.value, quote) : null
    if (range) return range
    await new Promise(resolve => requestAnimationFrame(resolve))
  }
  return null
}

/** Scroll a page quote's source to the middle of the preview. Resolves its range, or null when the text is gone. */
async function revealQuote(quote) {
  if (!await revealPage(quote.page)) return null
  const range = await waitForQuote(quote)
  if (!range || !host.value) return null
  const rect = range.getBoundingClientRect(), box = host.value.getBoundingClientRect()
  const dy = rect.top + rect.height / 2 - (box.top + box.height / 2)
  const dx = rect.right < box.left + 24 || rect.left > box.right - 24 ? rect.left + rect.width / 2 - (box.left + box.width / 2) : 0
  await animateScroll(scroll.value.left + dx, scroll.value.top + dy)
  // A translated layer can be replaced during the scroll. Never flash a stale range from another translation.
  return (host.value && resolveQuote(host.value, quote)) ?? (quote.layer === 'translation' ? null : range)
}

defineExpose({ revealPage, revealQuote })

// ── Lifecycle ────────────────────────────────────────────────────────────
async function loadPdfLayout() {
  try {
    const { pdf, initialOpen } = props.document
    const [ratios, action] = await Promise.all([
      pdfPageRatios(pdf), initialOpen && pdf.getOpenAction().catch(() => null),
    ])
    natural.value = { ratios }
    await nextTick()
    // Never reopen a web link, launch a file or override the position of a restored session.
    if (host.value && action && action.has('dest')) await pdfReader.navigate({ dest: action.get('dest') }, true)
  } catch {
    loadError.value = t('preview.documentError')
  }
}

onMounted(() => {
  measure()
  resizeObserver = new ResizeObserver(measure)
  resizeObserver.observe(host.value)
  host.value.addEventListener('wheel', onWheel, { passive: false })
  for (const [name, handler] of GESTURES) host.value.addEventListener(name, handler, { passive: false })
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerUp)
  if (props.document.kind === 'pdf') void loadPdfLayout()
})

onBeforeUnmount(() => {
  stopTween()
  resizeObserver?.disconnect()
  host.value?.removeEventListener('wheel', onWheel)
  for (const [name, handler] of GESTURES) host.value?.removeEventListener(name, handler)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerUp)
  clearTimeout(ringTimer)
  clearTimeout(translateTimer)
})
</script>
