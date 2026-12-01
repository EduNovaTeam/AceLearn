// Markdown 课件里 ```mermaid 代码块的图表。mermaid 很大，只在文档里真有图表时才加载。配色取当前应用主题
// （theme: 'base' + 主题的底色、文字色、边框色），主题换了由 MarkdownDocument 调用重画。画不出来的图表显示原因与源码。
import { t } from '@/i18n/Index.js'

let loading = null
let sequence = 0

/** The mermaid bundle (several MB with its diagram chunks) is split out and loaded on first use. */
function loadMermaid() {
  loading ??= import('mermaid').then(module => module.default)
  return loading
}

/**
 * mermaid 的配置：节点、连线、文字与注释框都用应用主题的颜色（theme: 'base'）。主题颜色还没载入时用 mermaid 自带的
 * 浅色 / 深色主题——base 主题拿到 undefined 的颜色会直接抛错。
 */
function mermaidConfig(theme, fontFamily) {
  const dark = theme?.scheme === 'dark'
  const base = { startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, fontFamily }
  const tokens = theme?.tokens
  const colours = Object.entries({
    background: tokens?.bgElevated,
    primaryColor: tokens?.bgAlt,
    primaryTextColor: tokens?.textPrimary,
    primaryBorderColor: tokens?.borderStrong,
    secondaryColor: tokens?.calloutInfoBg,
    tertiaryColor: tokens?.bgBase,
    lineColor: tokens?.textSecondary,
    textColor: tokens?.textPrimary,
    noteBkgColor: tokens?.calloutWarningBg,
    noteTextColor: tokens?.textPrimary,
    noteBorderColor: tokens?.calloutWarningBorder,
    edgeLabelBackground: tokens?.bgElevated,
    clusterBkg: tokens?.bgAlt,
    clusterBorder: tokens?.borderStrong,
  }).filter(([, value]) => typeof value === 'string' && value)
  if (colours.length < 14) return { ...base, theme: dark ? 'dark' : 'default', darkMode: dark }
  return { ...base, theme: 'base', darkMode: dark, themeVariables: { darkMode: dark, fontFamily, ...Object.fromEntries(colours) } }
}

function showFailure(block, error) {
  const message = document.createElement('p')
  message.className = 'md-diagram-error'
  message.textContent = t('markdown.diagramFailed', { reason: String(error?.message ?? error).split('\n')[0] })
  block.querySelector('.md-diagram-view').replaceChildren(message)
  block.dataset.state = 'error'
}

/** 文档里还没画或要按新主题重画的图表块。 */
export function diagramBlocks(root) {
  return [...root.querySelectorAll('.md-diagram[data-diagram="mermaid"]')]
}

/**
 * 按主题画出全部图表（逐个画，mermaid 不能并发渲染）。`isCurrent()` 变为 false（文档关闭或主题又变）时停下。
 * @param {HTMLElement} root 文档容器（要已挂在页面上，mermaid 需要量文字尺寸）
 * @param {{ key: string, scheme: string, tokens: Record<string, string> } | null} theme useThemeRuntime() 的状态
 */
export async function renderDiagrams(root, theme, isCurrent) {
  const blocks = diagramBlocks(root)
  if (!blocks.length) return
  // A diagram that cannot be drawn (or mermaid itself failing) shows its reason and source; the document always opens.
  let mermaid
  try {
    mermaid = await loadMermaid()
    if (!isCurrent()) return
    mermaid.initialize(mermaidConfig(theme, getComputedStyle(root).fontFamily))
  } catch (error) {
    if (isCurrent()) for (const block of blocks) showFailure(block, error)
    return
  }
  for (const block of blocks) {
    if (!isCurrent()) return
    const source = block.querySelector('.md-diagram-source')?.textContent ?? ''
    const view = block.querySelector('.md-diagram-view')
    try {
      // Measured inside the block, so labels are sized with the document's own font and line height.
      const { svg } = await mermaid.render(`deckrush-mermaid-${(sequence += 1)}`, source, view)
      if (!isCurrent()) return
      view.innerHTML = svg
      block.dataset.state = 'rendered'
      block.dataset.theme = theme?.key ?? ''
    } catch (error) {
      if (isCurrent()) showFailure(block, error)
    }
  }
}
