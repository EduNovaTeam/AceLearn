// markdown-it with the app's syntax set: CommonMark + GFM tables / strikethrough / autolinks, task lists, footnotes,
// sub / sup, ==mark==, ++ins++, definition lists, abbreviations, :emoji:, ::: info / tip / warning / danger containers,
// highlight.js code blocks with a copy button, and KaTeX math with mhchem (\ce, \pu). Emphasis next to CJK
// punctuation works (`**注意：**正文`). Raw HTML is passed through (callers decide whether to sanitize).
// Shared by the chat / explanation renderer and Markdown courseware.
import MarkdownIt from 'markdown-it'
import katex from 'katex'
import 'katex/contrib/mhchem'
import mdKatex from '@vscode/markdown-it-katex'
import mdCjkFriendly from 'markdown-it-cjk-friendly'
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
import commonHighlighter from 'highlight.js/lib/common'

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

function highlighted(hljs, code, language) {
  const name = LANGUAGE_ALIASES[language.toLowerCase()] || language.toLowerCase()
  if (name && hljs.getLanguage(name)) {
    try {
      return hljs.highlight(code, { language: name, ignoreIllegals: true }).value
    } catch { /* fall back to plain text */ }
  }
  return escapeHtml(code)
}

/** A highlighted code block with its copy button. */
export function codeBlock(hljs, code, info) {
  const language = codeLanguage(info)
  const languageClass = language ? ` class="language-${escapeHtml(language)}"` : ''
  return `<div class="code-block"><button type="button" class="code-copy-btn"><span class="code-copy-icon" aria-hidden="true"></span></button>`
    + `<pre class="hljs"><code${languageClass}>${highlighted(hljs, code, language)}</code></pre></div>`
}

/**
 * `[[p:5]]` in model output (the format the teaching rules ask for when an answer points at a courseware page) becomes
 * a page link; MarkdownContent turns its click into a jump. `label(page)` gives the link text, `pages` the page count:
 * a page outside 1..pages is left as literal text. Outside code spans and blocks only (an inline rule).
 */
export function usePageLinks(md, { label, pages }) {
  md.inline.ruler.before('link', 'page_link', (state, silent) => {
    const start = state.pos
    if (state.src.charCodeAt(start) !== 0x5b || state.src.charCodeAt(start + 1) !== 0x5b) return false
    const match = /^\[\[p:(\d{1,5})\]\]/.exec(state.src.slice(start))
    if (!match) return false
    const page = Number(match[1])
    if (page < 1 || page > pages()) return false
    if (!silent) {
      const token = state.push('page_link', '', 0)
      token.meta = { page }
    }
    state.pos += match[0].length
    return true
  })
  md.renderer.rules.page_link = (tokens, index) => {
    const { page } = tokens[index].meta
    return `<a href="#deckrush-page-${page}" class="page-link">${escapeHtml(label(page))}</a>`
  }
  return md
}

/**
 * @param {{ breaks: boolean, highlighter?: import('highlight.js').HLJSApi }} options `breaks`: a single newline becomes
 *   <br> (chat text) or stays a soft break (documents, as CommonMark). `highlighter`: highlight.js with the languages
 *   to color (the common set by default; courseware passes the full one).
 */
export function createMarkdown({ breaks, highlighter = commonHighlighter }) {
  const md = new MarkdownIt({ html: true, linkify: true, breaks, typographer: true })
  // Install the code renderer before KaTeX: the KaTeX plugin wraps it to claim ```math fences.
  md.renderer.rules.fence = (tokens, index) => codeBlock(highlighter, tokens[index].content, tokens[index].info)
  md.renderer.rules.code_block = (tokens, index) => codeBlock(highlighter, tokens[index].content, '')
  return md.use(mdCjkFriendly)
    .use(mdFootnote)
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
    .use(mdKatex, { katex, enableFencedBlocks: true, enableBareBlocks: true, throwOnError: false })
}
