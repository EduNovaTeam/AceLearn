<!--
  One PDF page of the file preview: a canvas plus a pdf.js TextLayer so text
  stays selectable (and quotable). Lazy strategy:
  pages render only when an IntersectionObserver sees them near
  the preview's scroll view; pages that leave the margin release their bitmap.
-->
<template>
  <div
    ref="root"
    class="doc-page pdf-page"
    :data-page-number="pageNumber"
    :style="{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }"
  >
    <canvas ref="canvas" class="pdf-page-canvas" data-testid="pdf-page-canvas" />
    <div
      ref="textLayer"
      class="pdf-text-layer"
      data-testid="pdf-text-layer"
      data-quote-root
      data-quote-kind="page"
      :data-quote-page="pageNumber"
    />
    <p v-if="error" class="doc-page-state" role="alert">{{ error }}</p>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as pdfjs from 'pdfjs-dist'
import { t } from '@/i18n/Index.js'

const props = defineProps({
  pdf: { type: Object, required: true },
  pageNumber: { type: Number, required: true },
  box: { type: Object, required: true },
  density: { type: Number, required: true },
  /** The preview's scroll container: pages within 1200px of its view render ahead of time. */
  scrollRoot: { type: Object, default: null },
})
const emit = defineEmits(['rendered'])

const root = ref(null)
const canvas = ref(null)
const textLayer = ref(null)
const error = ref('')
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
  if (canvas.value) {
    canvas.value.width = 0
    canvas.value.height = 0
  }
  textLayer.value?.replaceChildren()
}

async function render() {
  const key = `${props.box.width}:${props.density}`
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
  baseWidth = base.width
  const fit = props.box.width / base.width
  const display = page.getViewport({ scale: fit })
  const viewport = page.getViewport({ scale: fit * props.density })
  const element = canvas.value
  element.width = Math.ceil(viewport.width)
  element.height = Math.ceil(viewport.height)
  renderTask = page.render({ canvas: element, viewport })
  try {
    await renderTask.promise
  } catch (cause) {
    if (cause?.name !== 'RenderingCancelledException' && current === token) error.value = t('preview.pageRenderError')
    return
  } finally {
    renderTask = null
  }
  if (current !== token) return
  error.value = ''
  renderedKey = key
  const layer = textLayer.value
  layer.replaceChildren()
  layer.style.setProperty('--total-scale-factor', String(fit))
  try {
    textLayerTask = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport: display })
    await textLayerTask.render()
  } catch {
    // A missing text layer must not hide the page bitmap.
  } finally {
    textLayerTask = null
  }
  if (current === token) emit('rendered', props.pageNumber)
}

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
  if (baseWidth) textLayer.value?.style.setProperty('--total-scale-factor', String(props.box.width / baseWidth))
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => { void render() }, 150)
})

onBeforeUnmount(() => {
  clearTimeout(resizeTimer)
  disposed = true
  observer?.disconnect()
  release()
})
</script>
