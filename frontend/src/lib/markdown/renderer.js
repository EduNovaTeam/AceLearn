// markdown-it with the app's syntax set: CommonMark + GFM tables / strikethrough / autolinks, task lists, footnotes,
// sub / sup, ==mark==, ++ins++, definition lists, abbreviations, :emoji:, ::: info / tip / warning / danger containers,
// highlight.js code blocks with a copy button, and KaTeX math. Raw HTML is passed through (callers decide whether to
// sanitize). Shared by the chat / explanation renderer and Markdown courseware.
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

/**
 * @param {{ breaks: boolean }} options `breaks`: a single newline becomes <br> (chat text) or stays a soft break
 *   (documents, as CommonMark).
 */
export function createMarkdown({ breaks }) {
  const md = new MarkdownIt({ html: true, linkify: true, breaks, typographer: true })
  // Install the code renderer before KaTeX: the KaTeX plugin wraps it to claim ```math fences.
  md.renderer.rules.fence = (tokens, index) => codeBlock(tokens[index].content, tokens[index].info)
  md.renderer.rules.code_block = (tokens, index) => codeBlock(tokens[index].content, '')
  return md.use(mdFootnote)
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
}
