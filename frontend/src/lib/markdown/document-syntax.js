// Markdown 课件（不含对话）额外支持的写法，按常见笔记软件（GitHub、Obsidian、Typora、VitePress）补齐：
// - YAML Front Matter：显示成文件开头的属性块，不再被当成分隔线加标题；
// - 提示块：GitHub `> [!NOTE]`、Obsidian `> [!tip] 标题`（`-` / `+` 可折叠），以及 `::: tip 标题`、`::: details 标题` 等容器；
// - 公式：`\( … \)`、`\[ … \]`（文档不经过对话那套定界符规整）；
// - 标题锚点：每个标题有 id（GitHub 规则，可用 `{#id}` 自定），`[TOC]` / `[[toc]]` 生成目录；
// - Obsidian：`[[笔记|别名]]`、`[[#标题]]`、`![[图片.png|200]]`、`![[视频.mp4]]`，以及 `![说明|200](图片.png)` 的尺寸；
// - ```mermaid 代码块留作图表占位（lib/markdown/diagrams.js 渲染）。
// 文中的 id 统一加 `md-` 前缀，避免和应用自身的元素 id 冲突；`#锚点` 链接由 MarkdownDocument 处理点击。
import mdFrontMatter from 'markdown-it-front-matter'
import mdContainer from 'markdown-it-container'
import { codeBlock } from './renderer.js'

export const ANCHOR_PREFIX = 'md-'

/** GitHub 风格的标题锚点：小写，去掉标点，空白换成 `-`（中文等文字保留）。 */
export function slugify(text) {
  return String(text).trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-')
}

// ── 提示块 ─────────────────────────────────────────────────────────────────
/** 提示类型 → 配色（info / note / tip / important / warning / danger）。未列出的 Obsidian 自定义类型按 note。 */
const CALLOUT_KINDS = {
  note: 'note', quote: 'note', cite: 'note',
  info: 'info', abstract: 'info', summary: 'info', tldr: 'info', todo: 'info', question: 'info', help: 'info', faq: 'info',
  example: 'info',
  tip: 'tip', hint: 'tip', success: 'tip', check: 'tip', done: 'tip',
  important: 'important',
  warning: 'warning', caution: 'warning', attention: 'warning',
  danger: 'danger', error: 'danger', failure: 'danger', fail: 'danger', missing: 'danger', bug: 'danger',
}
const CALLOUT_MARKER = /^\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/
const capitalize = text => text.charAt(0).toUpperCase() + text.slice(1)

/** `> [!type] 标题` 的引用块改成提示块：引用块换成 div（可折叠时为 details），第一行换成标题。 */
function callouts(state) {
  const tokens = state.tokens
  for (let index = 0; index < tokens.length; index += 1) {
    const open = tokens[index]
    const inline = tokens[index + 2]
    if (open.type !== 'blockquote_open' || tokens[index + 1]?.type !== 'paragraph_open' || inline?.type !== 'inline') continue
    const [first, ...rest] = inline.content.split('\n')
    const marker = CALLOUT_MARKER.exec(first.trim())
    if (!marker) continue
    let depth = 0
    let close = -1
    for (let cursor = index; cursor < tokens.length; cursor += 1) {
      if (tokens[cursor].type === 'blockquote_open') depth += 1
      else if (tokens[cursor].type === 'blockquote_close' && (depth -= 1) === 0) { close = cursor; break }
    }
    if (close < 0) continue
    const type = marker[1].toLowerCase()
    const foldable = marker[2] !== ''
    const tag = foldable ? 'details' : 'div'
    open.tag = tag
    tokens[close].tag = tag
    open.attrs = [['class', `md-callout md-callout-${CALLOUT_KINDS[type] ?? 'note'}`], ['data-callout', type]]
    if (marker[2] === '+') open.attrSet('open', '')
    const titleOpen = new state.Token('callout_title_open', foldable ? 'summary' : 'p', 1)
    titleOpen.attrSet('class', 'md-callout-title')
    titleOpen.block = true
    const title = new state.Token('inline', '', 0)
    title.content = marker[3].trim() || capitalize(type)
    title.map = inline.map
    title.children = []
    const titleClose = new state.Token('callout_title_close', foldable ? 'summary' : 'p', -1)
    titleClose.block = true
    const body = rest.join('\n')
    if (body.trim()) {
      inline.content = body
      tokens.splice(index + 1, 0, titleOpen, title, titleClose)
    } else {
      tokens.splice(index + 1, 3, titleOpen, title, titleClose)
    }
  }
}

/** `::: 类型 标题` 容器（VitePress / VuePress 写法）：标题可选；details 可折叠。 */
const CONTAINER_KINDS = {
  info: 'info', note: 'note', tip: 'tip', important: 'important', warning: 'warning', caution: 'warning', danger: 'danger',
  details: 'note',
}

function containers(md) {
  for (const name of ['note', 'important', 'caution', 'details']) md.use(mdContainer, name)
  for (const [name, kind] of Object.entries(CONTAINER_KINDS)) {
    const details = name === 'details'
    md.renderer.rules[`container_${name}_open`] = (tokens, index) => {
      const title = tokens[index].info.trim().slice(name.length).trim()
      if (details) {
        return `<details class="md-callout md-callout-${kind}"><summary class="md-callout-title">${md.renderInline(title || 'Details')}</summary>\n`
      }
      const heading = title ? `<p class="md-callout-title">${md.renderInline(title)}</p>\n` : '\n'
      return `<div class="md-callout md-callout-${kind}" data-callout="${name}">${heading}`
    }
    md.renderer.rules[`container_${name}_close`] = () => (details ? '</details>\n' : '</div>\n')
  }
}

// ── 公式：\( … \) 与 \[ … \] ──────────────────────────────────────────────
/** 行内的 `\( … \)`（行内公式）与 `\[ … \]`（独立公式）；必须排在 Markdown 转义之前，否则反斜杠先被吃掉。 */
function bracketMathInline(state, silent) {
  const { src, pos } = state
  if (src.charCodeAt(pos) !== 0x5c) return false
  const opener = src[pos + 1]
  if (opener !== '(' && opener !== '[') return false
  const end = src.indexOf(opener === '(' ? '\\)' : '\\]', pos + 2)
  if (end < 0) return false
  const content = src.slice(pos + 2, end).trim()
  if (!content) return false
  if (!silent) {
    const token = state.push(opener === '(' ? 'math_inline' : 'math_inline_block', 'math', 0)
    token.markup = `\\${opener}`
    token.content = content
  }
  state.pos = end + 2
  return true
}

/** 单独成段的 `\[` … `\]`（可跨行）。 */
function bracketMathBlock(state, startLine, endLine, silent) {
  const begin = state.bMarks[startLine] + state.tShift[startLine]
  if (state.src.slice(begin, begin + 2) !== '\\[') return false
  let line = startLine
  let text = state.src.slice(begin + 2, state.eMarks[startLine])
  let content = ''
  for (;;) {
    const end = text.indexOf('\\]')
    if (end >= 0) {
      if (text.slice(end + 2).trim()) return false
      content += text.slice(0, end)
      break
    }
    content += `${text}\n`
    line += 1
    if (line >= endLine) return false
    text = state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line])
  }
  if (!content.trim()) return false
  if (silent) return true
  const token = state.push('math_block', 'math', 0)
  token.block = true
  token.markup = '\\['
  token.content = content.trim()
  token.map = [startLine, line + 1]
  state.line = line + 1
  return true
}

// ── 标题锚点与目录 ─────────────────────────────────────────────────────────
const CUSTOM_ID = /\s*\{#([^\s{}]+)\}\s*$/

function inlinePlainText(children) {
  return (children ?? []).map(child => (child.children ? inlinePlainText(child.children) : ['text', 'code_inline', 'math_inline'].includes(child.type) ? child.content : '')).join('')
}

/** 每个标题一个 id（`{#id}` 自定；重复的加 -1、-2），并把标题列表记在 env.headings 给目录用。 */
function headingAnchors(state) {
  const used = new Map()
  const headings = []
  state.tokens.forEach((open, index) => {
    if (open.type !== 'heading_open') return
    const inline = state.tokens[index + 1]
    let custom = ''
    const last = inline?.children?.at(-1)
    const match = last?.type === 'text' ? CUSTOM_ID.exec(last.content) : null
    if (match) {
      custom = match[1]
      last.content = last.content.slice(0, match.index)
      inline.content = inline.content.replace(CUSTOM_ID, '')
    }
    const text = inlinePlainText(inline?.children).trim()
    let slug = custom || slugify(text) || 'section'
    if (!custom) {
      const count = used.get(slug) ?? 0
      used.set(slug, count + 1)
      if (count) slug = `${slug}-${count}`
    }
    open.attrSet('id', ANCHOR_PREFIX + slug)
    headings.push({ level: Number(open.tag.slice(1)), text, slug })
  })
  state.env.headings = headings
}

const TOC_MARKER = /^\[\[?toc\]\]?$/i

/** 单独一段的 `[TOC]` / `[[toc]]` 换成目录。 */
function tableOfContents(state) {
  const tokens = state.tokens
  for (let index = 0; index + 2 < tokens.length; index += 1) {
    if (tokens[index].type !== 'paragraph_open' || tokens[index + 1].type !== 'inline') continue
    if (!TOC_MARKER.test(tokens[index + 1].content.trim()) || tokens[index + 2].type !== 'paragraph_close') continue
    const toc = new state.Token('md_toc', 'nav', 0)
    toc.block = true
    toc.map = tokens[index].map
    tokens.splice(index, 3, toc)
  }
}

function renderToc(md, headings) {
  if (!headings?.length) return ''
  const top = Math.min(...headings.map(heading => heading.level))
  const items = headings.map(heading => `<li class="md-toc-level-${heading.level - top}"><a href="#${md.utils.escapeHtml(heading.slug)}">${md.utils.escapeHtml(heading.text)}</a></li>`)
  return `<nav class="md-toc"><ul>${items.join('')}</ul></nav>\n`
}

// ── Obsidian 双链与嵌入、图片尺寸 ───────────────────────────────────────────
const IMAGE_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i
const VIDEO_EXTENSIONS = /\.(?:mp4|m4v|webm|ogv|mov)$/i
const AUDIO_EXTENSIONS = /\.(?:mp3|wav|ogg|oga|m4a|flac|aac|opus)$/i
const SIZE = /^(\d+)(?:x(\d+))?$/

/** `[[目标|别名]]` 与 `![[文件|尺寸]]`。 */
function wikiLinks(state, silent) {
  const { src, pos } = state
  const embed = src.startsWith('![[', pos)
  if (!embed && !src.startsWith('[[', pos)) return false
  const start = pos + (embed ? 3 : 2)
  const end = src.indexOf(']]', start)
  if (end < 0) return false
  const body = src.slice(start, end)
  if (!body.trim() || /[\n[\]]/.test(body)) return false
  if (!silent) state.push(embed ? 'wiki_embed' : 'wiki_link', '', 0).content = body
  state.pos = end + 2
  return true
}

function splitTarget(body) {
  const bar = body.indexOf('|')
  return bar < 0 ? [body.trim(), ''] : [body.slice(0, bar).trim(), body.slice(bar + 1).trim()]
}

function sizeAttributes(size, escape) {
  const match = SIZE.exec(size)
  if (!match) return ''
  return ` width="${escape(match[1])}"${match[2] ? ` height="${escape(match[2])}"` : ''}`
}

function renderWikiLink(md, body) {
  const escape = md.utils.escapeHtml
  const [target, alias] = splitTarget(body)
  const hash = target.indexOf('#')
  const note = (hash < 0 ? target : target.slice(0, hash)).replace(/\.md$/i, '')
  const heading = hash < 0 ? '' : target.slice(hash + 1)
  const label = alias || [note, heading].filter(Boolean).join(' › ')
  // A heading of this file is a working anchor; other notes are shown (they cannot be opened from here).
  if (!note && heading) return `<a class="md-wikilink" href="#${escape(slugify(heading))}">${escape(label)}</a>`
  return `<span class="md-wikilink" data-tooltip="${escape(target)}">${escape(label)}</span>`
}

function renderWikiEmbed(md, body) {
  const escape = md.utils.escapeHtml
  const [target, option] = splitTarget(body)
  const file = target.replace(/#.*$/, '')
  if (IMAGE_EXTENSIONS.test(file)) return `<img src="${escape(file)}" alt="${escape(option && !SIZE.test(option) ? option : file)}"${sizeAttributes(option, escape)}>`
  if (VIDEO_EXTENSIONS.test(file)) return `<video controls preload="metadata" src="${escape(file)}"${sizeAttributes(option, escape)}></video>`
  if (AUDIO_EXTENSIONS.test(file)) return `<audio controls preload="metadata" src="${escape(file)}"></audio>`
  return `<span class="md-wikilink md-wikiembed" data-tooltip="${escape(target)}">${escape(option || target.replace(/\.md$/i, ''))}</span>`
}

/** `![说明|200](图片)` / `![说明|200x100](图片)`：说明末尾的尺寸变成宽高。 */
function imageSizes(state) {
  for (const block of state.tokens) {
    for (const token of block.children ?? []) {
      if (token.type !== 'image') continue
      const bar = token.content.lastIndexOf('|')
      const match = bar < 0 ? null : SIZE.exec(token.content.slice(bar + 1).trim())
      if (!match) continue
      const alt = new state.Token('text', '', 0)
      alt.content = token.content.slice(0, bar).trim()
      token.children = [alt]
      token.content = alt.content
      token.attrSet('width', match[1])
      if (match[2]) token.attrSet('height', match[2])
    }
  }
}

/**
 * 给课件用的 markdown-it 实例装上上面这些写法。
 * @param {import('markdown-it').default} md createMarkdown 的结果
 * @param {{ highlighter: import('highlight.js').HLJSApi }} options Front Matter 用同一套代码高亮
 */
export function useDocumentSyntax(md, { highlighter }) {
  md.use(mdFrontMatter, () => {})
  md.renderer.rules.front_matter = tokens => `<div class="md-front-matter">${codeBlock(highlighter, `${tokens[0].meta}\n`, 'yaml')}</div>\n`
  md.core.ruler.before('inline', 'md_callouts', callouts)
  containers(md)
  md.inline.ruler.before('escape', 'math_bracket_inline', bracketMathInline)
  md.block.ruler.after('blockquote', 'math_bracket_block', bracketMathBlock, { alt: ['paragraph', 'reference', 'blockquote', 'list'] })
  md.inline.ruler.before('link', 'wiki_link', wikiLinks)
  md.renderer.rules.wiki_link = (tokens, index) => renderWikiLink(md, tokens[index].content)
  md.renderer.rules.wiki_embed = (tokens, index) => renderWikiEmbed(md, tokens[index].content)
  md.core.ruler.after('inline', 'md_heading_anchors', headingAnchors)
  md.core.ruler.after('md_heading_anchors', 'md_toc', tableOfContents)
  md.core.ruler.after('md_toc', 'md_image_sizes', imageSizes)
  md.renderer.rules.md_toc = (tokens, index, options, env) => renderToc(md, env.headings)
  const fence = md.renderer.rules.fence
  md.renderer.rules.fence = (tokens, index, options, env, self) => {
    const language = tokens[index].info.trim().split(/\s+/)[0].toLowerCase()
    if (language !== 'mermaid') return fence(tokens, index, options, env, self)
    return `<div class="md-diagram" data-diagram="mermaid"><pre class="md-diagram-source">${md.utils.escapeHtml(tokens[index].content)}</pre><div class="md-diagram-view"></div></div>\n`
  }
  return md
}
