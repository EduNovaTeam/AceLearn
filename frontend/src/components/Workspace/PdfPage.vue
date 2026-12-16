<!--
  One PDF page of the file preview: a canvas plus a pdf.js TextLayer so text
  stays selectable (and quotable). Lazy strategy:
  pages render only when an IntersectionObserver sees them near
  the preview's scroll view; pages that leave the margin release their bitmap.
  With a `translation` (「一键翻译」) each translated text block is covered by its
  translation: the block's surroundings give the backdrop and text colours, and
  the text shrinks until it fits the original's height. The overlay is laid out
  in a fixed 1000px-wide space scaled to the page, so zooming never refits it.
  With 「课件使用主题配色」 the rendered bitmap is recoloured to the theme (lib/pdf/theme.js) before
  the translation colours are sampled, so translations follow it.
-->
<template>
  <div
    ref="root"
    class="doc-page pdf-page"
    :data-page-number="pageNumber"
    :data-courseware-theme="themeState || null"
    :style="{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }"
  >
    <canvas ref="canvas" class="pdf-page-canvas" :class="{ 'is-painting': painting }" data-testid="pdf-page-canvas" />
    <div
      v-if="textLayer && !pdf.isPureXfa"
      ref="textLayerElement"
      class="pdf-text-layer"
      data-testid="pdf-text-layer"
      data-quote-root
      data-quote-kind="page"
      :data-quote-page="pageNumber"
    />
    <div
      v-if="overlay.length"
      ref="overlayElement"
      class="pdf-translation-layer"
      data-testid="pdf-translation-layer"
      data-quote-root
      data-quote-kind="page"
      :data-quote-page="pageNumber"
      data-quote-layer="translation"
      :style="overlayStyle"
    >
      <div
        v-for="item in overlay"
        :key="item.index"
        class="pdf-translation-block"
        :class="{ 'is-busy': item.busy }"
        :data-limit="item.limit"
        :style="item.style"
      ><div class="pdf-translation-text">{{ item.text }}</div></div>
    </div>
    <div ref="interactions" class="pdf-interactions" />
    <p v-if="error" class="doc-page-state" role="alert">{{ error }}</p>
    <small v-else-if="layerError" class="pdf-layer-error" role="alert">{{ t('pdf.interactionError') }}</small>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import * as pdfjs from 'pdfjs-dist'
import { t } from '@/i18n/Index.js'
import { shrinkToFit } from '@/lib/translation/fit.js'
import { blockPaint } from '@/lib/translation/paint.js'
import { themePdfCanvas } from '@/lib/pdf/theme.js'
import { pageInteractions } from '@/lib/pdf/interactions.js'
import { useCoursewarePalette } from '@/composables/useCoursewarePalette.js'

const props = defineProps({
  pdf: { type: Object, required: true },
  reader: { type: Object, required: true },
  pageNumber: { type: Number, required: true },
  box: { type: Object, required: true },
  density: { type: Number, required: true },
  /** The preview's scroll container: pages within 1200px of its view render ahead of time. */
  scrollRoot: { type: Object, default: null },
  /** 「一键翻译」本页的译文 { blocks, texts }（lib/translation/translator.js），没有时只显示原文。 */
  translation: { type: Object, default: null },
  /** false：不生成可选中的文字层（两列对照时右侧译文列的页面）。 */
  textLayer: { type: Boolean, default: true },
})
const emit = defineEmits(['rendered'])

const root = ref(null)
const canvas = ref(null)
const textLayerElement = ref(null)
const overlayElement = ref(null)
const interactions = ref(null)
const layerError = ref(false)
let interactive = null
const error = ref('')
/** 「课件使用主题配色」：'themed' 已换色，'original' 深色页保持原样，'' 未开启。 */
const themeState = ref('')
const palette = useCoursewarePalette()
/** pdf.js paints over several frames: with the theme on, the canvas stays hidden until it is recoloured. */
const painting = ref(false)
let visible = false
let renderedKey = ''
let renderTask = null
let textLayerTask = null
let observer = null
let disposed = false
let token = 0
/** Page width at scale 1 (PDF points), known after the first render. */
let baseWidth = 0

function cancel() {
  renderTask?.cancel()
  renderTask = null
  textLayerTask?.cancel()
  textLayerTask = null
}

function release() {
  token++
  cancel()
  renderedKey = ''
  painting.value = false
  if (canvas.value) {
    canvas.value.width = 0
    canvas.value.height = 0
  }
  textLayerElement.value?.replaceChildren()
  interactive?.destroy()
  interactive = null
  layerError.value = false
}

async function render() {
  const theme = palette.value
  const key = `${props.box.width}:${props.density}:${theme?.key ?? ''}:${props.reader.layerVersion}`
  if (disposed || !visible || key === renderedKey) return
  const current = ++token
  cancel()
  let page
  try {
    page = await props.pdf.getPage(props.pageNumber)
  } catch {
    if (current === token) error.value = t('preview.pageLoadError')
    return
  }
  if (current !== token) return
  const base = page.getViewport({ scale: 1 })
  baseWidth = base.width / page.userUnit
  const fit = props.box.width / base.width
  const display = page.getViewport({ scale: fit })
  const viewport = page.getViewport({ scale: fit * props.density })
  const element = canvas.value
  element.width = Math.ceil(viewport.width)
  element.height = Math.ceil(viewport.height)
  painting.value = Boolean(theme)
  const original = props.textLayer
  const layer = interactive ??= pageInteractions({ pdf: props.pdf, page, reader: props.reader, original })
  const task = page.render({
    canvas: element, viewport, recordImages: Boolean(theme),
    optionalContentConfigPromise: props.reader.layerPromise,
    annotationMode: original ? pdfjs.AnnotationMode.ENABLE_FORMS : pdfjs.AnnotationMode.ENABLE,
    annotationCanvasMap: original ? layer.canvases : null,
  })
  renderTask = task
  try {
    await task.promise
  } catch (cause) {
    if (cause?.name !== 'RenderingCancelledException' && current === token) {
      error.value = t('preview.pageRenderError')
      painting.value = false
    }
    return
  } finally {
    if (renderTask === task) renderTask = null
  }
  if (current !== token) return
  error.value = ''
  themeState.value = theme ? themePdfCanvas(element, theme, task.imageCoordinates ?? page.imageCoordinates) : ''
  painting.value = false
  renderedKey = key
  samplePaints()
  root.value.style.setProperty('--total-scale-factor', String(fit * page.userUnit))
  try {
    await layer.render(interactions.value, display)
  } catch {
    if (current === token) layerError.value = true
  }
  if (current !== token) return
  const text = textLayerElement.value
  if (text && !page.isPureXfa) {
    text.replaceChildren()
    const task = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport: display })
    textLayerTask = task
    try {
      await task.render()
    } catch {
      // A missing text layer must not hide the page bitmap.
    } finally {
      if (textLayerTask === task) textLayerTask = null
    }
  }
  if (current === token) emit('rendered', props.pageNumber)
}

// ── 「一键翻译」 overlay ─────────────────────────────────────────────────
/** Width of the overlay's layout space; its height follows the page's aspect ratio. */
const OVERLAY_WIDTH = 1000
/** Backdrop and text colours of each block, sampled from the rendered bitmap. */
const paints = shallowRef(null)

function samplePaints() {
  const blocks = props.translation?.blocks
  const element = canvas.value
  if (!blocks || !renderedKey || !element?.width) return
  const { width, height } = element
  try {
    const context = element.getContext('2d')
    paints.value = blocks.map((block) => {
      const margin = Math.max(2, block.size * width * 0.3)
      const left = Math.max(0, Math.floor(block.x * width - margin)), top = Math.max(0, Math.floor(block.y * height - margin))
      const right = Math.min(width, Math.ceil((block.x + block.width) * width + margin))
      const bottom = Math.min(height, Math.ceil((block.y + block.height) * height + margin))
      return blockPaint(context.getImageData(left, top, Math.max(1, right - left), Math.max(1, bottom - top)))
    })
  } catch {
    paints.value = null
  }
}

// Rounded: zooming keeps the aspect ratio, so the overlay (and its fitted text) stays as it is.
const overlayHeight = computed(() => Math.round((OVERLAY_WIDTH * props.box.height * 100) / Math.max(1, props.box.width)) / 100)
const overlayStyle = computed(() => ({
  width: `${OVERLAY_WIDTH}px`,
  height: `${overlayHeight.value}px`,
  transform: `scale(${props.box.width / OVERLAY_WIDTH})`,
}))
const overlay = computed(() => {
  const blocks = props.translation?.blocks, texts = props.translation?.texts, colours = paints.value
  if (!blocks || !colours || colours.length !== blocks.length) return []
  return blocks.flatMap((block, index) => {
    const text = texts?.[index]
    if (typeof text !== 'string') return []
    const font = block.size * OVERLAY_WIDTH, pad = font * 0.15
    const height = block.height * overlayHeight.value
    const { background, color, busy } = colours[index]
    return [{
      index,
      text,
      busy,
      // Into half the padding: one line of text (line height 1.18) is a little taller than the glyph box.
      limit: height + pad,
      style: {
        left: `${block.x * OVERLAY_WIDTH - pad}px`,
        top: `${block.y * overlayHeight.value - pad}px`,
        width: `${block.width * OVERLAY_WIDTH + pad * 2}px`,
        minHeight: `${height + pad * 2}px`,
        padding: `${pad}px`,
        '--font': `${font}px`,
        '--backdrop': background,
        color,
        textAlign: block.align,
      },
    }]
  })
})

// A new translation needs fresh colours; the bitmap may already be there.
watch(() => props.translation, () => {
  paints.value = null
  samplePaints()
})

// Translations are longer than their originals: shrink each block until it fits the original's height.
watch(overlay, async () => {
  await nextTick()
  for (const element of overlayElement.value?.children ?? []) {
    const text = element.firstElementChild
    shrinkToFit({
      measure: () => text.offsetHeight,
      limit: Number(element.dataset.limit),
      apply: scale => element.style.setProperty('--fit', String(scale)),
    })
  }
}, { flush: 'post' })

onMounted(() => {
  observer = new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1]
    visible = entry.isIntersecting
    if (visible) void render()
    else release()
  }, { root: props.scrollRoot, rootMargin: '1200px 600px', threshold: 0 })
  observer.observe(root.value)
})

// While the page is being resized (zoom, panels, window) the stretched bitmap stands in and the text
// layer follows at once; the bitmap re-renders once the width settles.
let resizeTimer = null
watch(() => [props.density, props.box.width], () => {
  if (baseWidth) root.value.style.setProperty('--total-scale-factor', String(props.box.width / baseWidth))
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => { void render() }, 150)
})

// Redraw visible pages on palette or PDF layer changes, leaving hidden pages lazy.
watch([() => palette.value?.key, () => props.reader.layerVersion], () => { void render() })

onBeforeUnmount(() => {
  clearTimeout(resizeTimer)
  disposed = true
  observer?.disconnect()
  release()
})
</script>
