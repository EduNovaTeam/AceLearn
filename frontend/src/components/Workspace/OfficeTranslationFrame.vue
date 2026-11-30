<!--
  The translated copy of the PPT / Word pages (「一键翻译」, lib/translation/office.js):
  shown at the same scale as the original — beside it when the original is
  shown, otherwise in its place. Once attached, the translated paragraphs are
  shrunk to their originals' heights.
-->
<template>
  <div
    ref="frame"
    class="office-frame office-translation-frame"
    data-testid="office-translation"
    :style="{ left: `${left}px`, top: `${top}px`, '--office-scale': scale }"
  />
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps({
  view: { type: Object, required: true },
  scale: { type: Number, required: true },
  left: { type: Number, default: 0 },
  top: { type: Number, default: 0 },
})

const frame = ref(null)

function adopt(view, previous) {
  previous?.container.remove()
  view.container.style.transform = 'scale(var(--office-scale))'
  frame.value.append(view.container)
  view.fitAll()
}

onMounted(() => adopt(props.view))
watch(() => props.view, (view, previous) => adopt(view, previous))
onBeforeUnmount(() => props.view.container.remove())
</script>
