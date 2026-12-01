<!--
  Model Markdown renderer for explanation cards and chat answers; the syntax set is lib/markdown/renderer.js.
  Raw HTML is allowed only through the sanitizer (lib/learning/safe-math.js). Streaming
  safety (unclosed formulas buffered, whole-formula appearance, 「公式未能显示」
  on KaTeX failures) is kept.
-->
<template>
  <div v-if="html" ref="root" data-testid="message-content" class="markdown" v-html="html" @click="onClick" />
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { locale, t } from '@/i18n/Index.js'
import { normalizeMathDelimiters } from '@/lib/learning/math-delimiters.js'
import { sanitizeMathHtml } from '@/lib/learning/safe-math.js'
import { createMarkdown } from '@/lib/markdown/renderer.js'

const md = createMarkdown({ breaks: true })

const props = defineProps({
  content: { type: String, default: '' },
  streaming: { type: Boolean, default: false },
})

const root = ref(null)
const timers = new Map()

const html = computed(() => {
  const source = normalizeMathDelimiters(props.content, true, props.streaming)
  if (!source.trim()) return ''
  return sanitizeMathHtml(md.render(source))
})

// Copy buttons come from our renderer, so their labels are set after each render (and on locale change).
function labelButtons() {
  for (const button of root.value?.querySelectorAll('.code-copy-btn') ?? []) {
    button.setAttribute('aria-label', t(button.classList.contains('copied') ? 'markdown.copied' : 'markdown.copyCode'))
  }
}
onMounted(labelButtons)
watch([html, locale], labelButtons, { flush: 'post' })

async function onClick(event) {
  const button = event.target.closest?.('.code-copy-btn')
  if (!button || !root.value?.contains(button)) return
  const code = button.closest('.code-block')?.querySelector('pre code')?.textContent ?? ''
  if (!code) return
  try {
    await navigator.clipboard.writeText(code)
  } catch {
    return
  }
  button.classList.add('copied')
  labelButtons()
  clearTimeout(timers.get(button))
  timers.set(button, setTimeout(() => {
    button.classList.remove('copied')
    labelButtons()
    timers.delete(button)
  }, 1400))
}

onBeforeUnmount(() => { for (const timer of timers.values()) clearTimeout(timer) })
</script>
