<!--
  File preview (middle column of the learning area). The whole lecture is one
  scrolling column of pages, centred; the wheel or a two-finger swipe scrolls
  it, Ctrl/⌘ + wheel or a pinch zooms about the pointer (20%–400%). 100% is the
  width that fills the preview when the session opens; afterwards resizing or
  collapsing the side columns (or the window) never changes the page size, only
  zooming does, and clicking the percentage fits the pages to the current width
  again. Text on pages stays selectable (LearningArea turns a finished
  selection into a quote).

  Focus: the page nearest the vertical centre of the preview is focused
  automatically; clicking a page pins focus to it, clicking the margin (or the
  centred page) returns to automatic focus. The focused page is what the
  explanation column shows and what questions are about. Hovering a page without
  an explanation offers 「讲解本页」 at its top-right corner. The preview opens on
  the page the session was left on and keeps the spot in view while its width
  changes (window resize, side columns, zoom).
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
    >
      <div v-if="size.width" class="doc-preview-content" :style="contentStyle">
        <template v-if="document.kind === 'pdf'">
          <PdfPage
            v-for="(box, index) in pages"
            :key="index"
            :pdf="document.pdf"
            :page-number="index + 1"
            :box="box"
            :density="density"
            :scroll-root="host"
            @rendered="emit('rendered')"
          />
        </template>
        <OfficeFrame
          v-else
          :office="document.office"
          :page-width="pageWidth"
          :left="placed?.left ?? Math.max(SIDE_PADDING, (size.width - pageWidth) / 2)"
          :top="placed?.top ?? TOP_PADDING"
          @layout="(next) => { natural = next }"
          @rendered="emit('rendered')"
        />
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
            round
            data-testid="explain-page"
            :disabled="disabled || generating"
            @click="explain(explainSlot.page)"
          >
            <template #icon><n-icon :component="SparklesOutline" /></template>
            {{ t('preview.explainPage') }}
          </n-button>
        </div>
      </div>
      <p v-if="loadError" class="doc-preview-loading" role="alert">{{ loadError }}</p>
      <div v-else-if="!ready" class="doc-preview-loading" role="status"><n-spin :size="28" /></div>
    </div>
    <div class="doc-zoom-bubble glass-surface" data-preview-control>
      <n-button
        text
        size="small"
        class="doc-zoom-reset"
        data-testid="document-zoom"
        :title="t('preview.resetZoom')"
        :disabled="!ready"
        @click="fitToWidth"
      >{{ zoomLabel }}</n-button>
    </div>
    <div
      v-if="ready && pages.length"
      class="doc-page-bubble glass-surface"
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
        :allow-input="value => /^\d{0,5}$/.test(value)"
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
        :style="{ width: pageFieldWidth }"
        :title="t('preview.pageJump')"
        @click="startPageEdit"
      >{{ focusedPage || 1 }}</n-button>
      <span class="doc-page-total" data-testid="page-indicator-total">/ {{ pages.length }}</span>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NIcon, NInput, NSpin } from 'naive-ui'
import { SparklesOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import {
  anchorAt, anchorPoint, centerPage, clamp, clampZoom, fitWidth, pageAt, pageBandAt, pageWidthAt, placeColumn, revealTop,
  scaleColumn, SIDE_PADDING, stackPages, TOP_PADDING,
} from '@/lib/layout/preview.js'
import { pdfPageRatios } from '@/lib/pdf/layout.js'
import { resolveQuote } from '@/lib/learning/quotes.js'
import PdfPage from './PdfPage.vue'
import OfficeFrame from './OfficeFrame.vue'

const props = defineProps({
  workspace: { type: Object, required: true },
  document: { type: Object, required: true },
  /** Pages that have (or are generating) an explanation: no 「讲解本页」 on hover. */
  explained: { type: Set, default: () => new Set() },
  /** An explanation is being generated (the explain lane is busy). */
  generating: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['explain', 'focus', 'rendered'])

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

// ── Layout ───────────────────────────────────────────────────────────────
/** Before opening, 100% follows the preview width; from then on the page size ignores the preview width. */
const base = computed(() => fixedBase.value || (size.value.width ? fitWidth(size.value.width) : 0))
const pageWidth = computed(() => (base.value ? pageWidthAt(base.value, zoom.value) : 0))
const column = computed(() => {
  if (!pageWidth.value || !natural.value) return null
  return props.document.kind === 'pdf' ? stackPages(natural.value.ratios, pageWidth.value) : scaleColumn(natural.value, pageWidth.value)
})
const placed = computed(() => (column.value ? placeColumn(column.value, size.value) : null))
const pages = computed(() => placed.value?.pages ?? [])
const ready = computed(() => !!placed.value && restored.value)
const contentStyle = computed(() => (placed.value
  ? { width: `${placed.value.width}px`, height: `${placed.value.height}px` }
  : { width: '100%', height: '100%' }))
const zoomLabel = computed(() => `${Math.round(zoom.value * 100)}%`)

// ── Focus ────────────────────────────────────────────────────────────────
const autoPage = computed(() => (ready.value ? centerPage(pages.value, scroll.value.top, size.value.height) : 0))
const focusedPage = computed(() => {
  if (!ready.value) return 0
  if (revealing.value) return revealing.value
  return focus.value.mode === 'manual' ? focus.value.page : autoPage.value
})
const focusBox = computed(() => {
  const box = pages.value[focusedPage.value - 1]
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
const pageFieldWidth = computed(() => `calc(${String(pages.value.length).length}ch + 12px)`)
async function startPageEdit() {
  pageDraft.value = String(focusedPage.value || 1)
  pageEditing.value = true
  await nextTick()
  pageInput.value?.focus()
  pageInput.value?.select()
}
function commitPageJump() {
  const page = Number(pageDraft.value)
  pageEditing.value = false
  if (!Number.isSafeInteger(page) || page < 1 || page > pages.value.length) return
  void revealPage(page)
}

// ── 「讲解本页」 at the top-right corner of the hovered page ───────────────
// It slides down with the view while the top of a tall page is scrolled away, so it stays visible.
const explainSlot = computed(() => {
  const page = hoverPage.value
  const box = pages.value[page - 1]
  if (!box || props.explained.has(page)) return null
  const top = clamp(scroll.value.top + 12, box.top + 12, box.top + box.height - 44)
  return { page, style: { left: `${box.left + box.width - 12}px`, top: `${top}px` } }
})

function explain(page) {
  // The explanation panel shows the focused page: focus the page being explained.
  focus.value = page === autoPage.value ? { mode: 'auto', page: 0 } : { mode: 'manual', page }
  emit('explain', page)
}

// ── Scrolling ────────────────────────────────────────────────────────────
function onScroll() {
  const element = host.value
  if (!element) return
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
  const anchor = reuse ? held.anchor : anchorAt(previous.pages, { x: scroll.value.left + from.x, y: scroll.value.top + from.y })
  const point = anchorPoint(next.pages, anchor)
  if (!point) return
  setScroll(point.x - to.x, point.y - to.y)
  held = { anchor, to, left: scroll.value.left, top: scroll.value.top }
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

function hostPoint(event) {
  const rect = host.value.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}
function contentPoint(event) {
  const point = hostPoint(event)
  return { x: point.x + scroll.value.left, y: point.y + scroll.value.top }
}

function onWheel(event) {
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
  const box = pages.value[page - 1]
  hoverPage.value = box && point.x >= box.left && point.x <= box.left + box.width ? page : 0
}

function onPointerDown(event) {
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
  const page = pageAt(pages.value, contentPoint(event))
  focus.value = !page || page === autoPage.value ? { mode: 'auto', page: 0 } : { mode: 'manual', page }
}

// ── Reveal (page jumps, chat page labels and quote chips) ───────────────
/** Scroll a page to the middle of the preview (top-aligned when taller) and focus it. */
async function revealPage(page) {
  const box = pages.value[page - 1]
  if (!ready.value || !box) return false
  focus.value = { mode: 'auto', page: 0 }
  revealing.value = page
  await animateScroll(scroll.value.left, revealTop(box, size.value.height))
  if (revealing.value === page) revealing.value = 0
  return true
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
  // Pages far from the view release their text layer; re-resolve after moving.
  return (host.value && resolveQuote(host.value, quote)) ?? range
}

defineExpose({ revealPage, revealQuote })

// ── Lifecycle ────────────────────────────────────────────────────────────
async function loadPdfLayout() {
  try {
    natural.value = { ratios: await pdfPageRatios(props.document.pdf) }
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
})
</script>
