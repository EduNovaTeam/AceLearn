<!--
  PPT / Word pages rendered by @vue-office. The rendered container (owned by
  the session's OfficeDocument) is moved into this frame and scaled so its
  natural width fills the preview's page width; each page element becomes a
  quote root so selected text can be quoted into the chat. `hidden` keeps the
  pages laid out (page text, screenshots and measurements still work) but
  invisible, while the translation (「一键翻译」) is shown in their place.
  「课件使用主题配色」 recolours the pages in place (lib/documents/office-theme.js).
-->
<template>
  <div
    ref="frame"
    class="office-frame"
    :class="{ 'is-hidden': hidden }"
    :style="{ left: `${left}px`, top: `${top}px`, '--office-scale': scale }"
  />
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCoursewarePalette } from '@/composables/useCoursewarePalette.js'

const props = defineProps({
  office: { type: Object, required: true },
  pageWidth: { type: Number, required: true },
  /** Position of the page column in the preview's scroll content. */
  left: { type: Number, default: 0 },
  top: { type: Number, default: 0 },
  hidden: { type: Boolean, default: false },
})
const emit = defineEmits(['layout', 'rendered'])

const frame = ref(null)
const natural = ref(null)
const scale = computed(() => (natural.value?.width ? props.pageWidth / natural.value.width : 1))
let release = null
let observer = null
const palette = useCoursewarePalette()

function measure() {
  const next = props.office.layout()
  if (!next.width) return
  natural.value = next
  emit('layout', next)
}

function markPages() {
  props.office.pages.forEach((element, index) => {
    element.dataset.quoteRoot = ''
    element.dataset.quoteKind = 'page'
    element.dataset.quotePage = String(index + 1)
    element.classList.add('doc-page')
  })
}

onMounted(() => {
  release = props.office.adopt(frame.value)
  props.office.container.style.transform = 'scale(var(--office-scale))'
  markPages()
  measure()
  // Late web fonts and images change page heights after the first render.
  observer = new ResizeObserver(() => measure())
  observer.observe(props.office.container)
  if (props.office.kind === 'md') {
    // Adjacent sections can gain and lose the same amount of height without resizing the document itself.
    for (const page of props.office.pages) observer.observe(page, { box: 'border-box' })
  }
  emit('rendered')
  void props.office.setTheme(palette.value)
})

watch(scale, () => emit('rendered'), { flush: 'post' })
watch(() => palette.value?.key, () => { void props.office.setTheme(palette.value) })

onBeforeUnmount(() => {
  observer?.disconnect()
  props.office.container.style.transform = ''
  release?.()
})
</script>
