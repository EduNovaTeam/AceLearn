<!--
  Model Markdown renderer for explanation cards and chat answers. Syntax set:
  CommonMark + GFM tables/strikethrough/
  autolinks, task lists, footnotes, sub/sup, ==mark==, ++ins++, definition
  lists, abbreviations, :emoji:, ::: info/tip/warning/danger containers,
  highlight.js code blocks with a copy button, and KaTeX math. Raw HTML is
  allowed only through the sanitizer (lib/learning/safe-math.js). Streaming
  safety (unclosed formulas buffered, whole-formula appearance, 「公式未能显示」
  on KaTeX failures) is kept.
-->
<template>
  <div v-if="html" ref="root" :data-testid="testId || undefined" class="markdown" v-html="html" @click="onClick" />
</template>

<script>
import MarkdownIt from 'markdown-it'
import mdKatex from '@vscode/markdown-it-katex'
import mdFootnote from 'markdown-it-footnote'
import mdSub from 'markdown-it-sub'
import mdSup from 'markdown-it-sup'
import mdMark from 'markdown-it-mark'
import mdIns from 'markdown-it-ins'
import mdDeflist from 'markdown-it-deflist'
import mdAbbr from 'markdown-it-abbr'
import { full as mdEmoji } from 'markdown-it-emoji'
import mdTaskLists from 'markdown-it-task-lists'
import mdContainer from 'markdown-it-container'
import hljs from 'highlight.js/lib/common'

const LANGUAGE_ALIASES = {
  js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python',
  cplusplus: 'cpp', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', shell: 'bash', sh: 'bash', zsh: 'bash',
  ps: 'powershell', ps1: 'powershell', md: 'markdown', yml: 'yaml',
}

function escapeHtml(text) {
  return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function codeLanguage(info) {
  return (String(info || '').trim().split(/\s+/)[0] || '').replace(/[^\w#+.-]/g, '').slice(0, 32)
}

function highlighted(code, language) {
  const name = LANGUAGE_ALIASES[language.toLowerCase()] || language.toLowerCase()
  if (name && hljs.getLanguage(name)) {
    try {
      return hljs.highlight(code, { language: name, ignoreIllegals: true }).value
    } catch { /* fall back to plain text */ }
  }
  return escapeHtml(code)
}

function codeBlock(code, info) {
  const language = codeLanguage(info)
  const languageClass = language ? ` class="language-${escapeHtml(language)}"` : ''
  return `<div class="code-block"><button type="button" class="code-copy-btn"><span class="code-copy-icon" aria-hidden="true"></span></button>`
    + `<pre class="hljs"><code${languageClass}>${highlighted(code, language)}</code></pre></div>`
}

const md = new MarkdownIt({ html: true, linkify: true, breaks: true, typographer: true })
// Install the code renderer before KaTeX: the KaTeX plugin wraps it to claim ```math fences.
md.renderer.rules.fence = (tokens, index) => codeBlock(tokens[index].content, tokens[index].info)
md.renderer.rules.code_block = (tokens, index) => codeBlock(tokens[index].content, '')
md.use(mdFootnote)
  .use(mdSub)
  .use(mdSup)
  .use(mdMark)
  .use(mdIns)
  .use(mdDeflist)
  .use(mdAbbr)
  .use(mdEmoji)
  .use(mdTaskLists, { enabled: false, label: true })
  .use(mdContainer, 'info')
  .use(mdContainer, 'tip')
  .use(mdContainer, 'warning')
  .use(mdContainer, 'danger')
  .use(mdKatex, { enableFencedBlocks: true, enableBareBlocks: true, throwOnError: false })

export { md }
</script>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { locale, t } from '@/i18n/Index.js'
import { normalizeMathDelimiters } from '@/lib/learning/math-delimiters.js'
import { sanitizeMathHtml } from '@/lib/learning/safe-math.js'

const props = defineProps({
  content: { type: String, default: '' },
  streaming: { type: Boolean, default: false },
  /** data-testid of the rendered root; the reasoning body passes '' so `message-content` stays unique to answers. */
  testId: { type: String, default: 'message-content' },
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
