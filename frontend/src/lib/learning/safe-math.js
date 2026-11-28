// KaTeX failure handling for the Markdown-it renderer.
//
// @vscode/markdown-it-katex renders an invalid formula as ordinary red KaTeX
// output whose MathML annotation still carries the LaTeX source. Sanitization
// drops that annotation, so failures are resolved on the inert rendered tree
// first (DOMParser never executes scripts or loads resources), and only then is
// the HTML sanitized for v-html.
import katex from 'katex'
import DOMPurify from 'dompurify'
import { t } from '@/i18n/Index.js'

/** Default copy; the rendered node resolves the active locale. */
export const MATH_FAILED_TEXT = '公式未能显示'
export const MATH_FAILED_CLASS = 'math-failed'

/** True when KaTeX can render the source; used to keep the fallback honest. */
export function rendersAsMath(source) {
  try {
    katex.renderToString(source, { throwOnError: true, strict: false, trust: false })
    return true
  } catch {
    return false
  }
}

/** Replace invalid math before KaTeX's fallback can expose its source. */
export function replaceFailedMath(root) {
  const replace = (node) => {
    const replacement = (node.ownerDocument ?? document).createElement('span')
    replacement.className = MATH_FAILED_CLASS
    replacement.textContent = t('markdown.mathFailed')
    node.replaceWith(replacement)
  }
  // Some KaTeX configurations emit a dedicated error element.
  for (const node of [...root.querySelectorAll('.katex-error')]) replace(node)
  // Re-render every formula strictly; a parse error becomes readable text.
  for (const node of [...root.querySelectorAll('.katex')]) {
    const source = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? ''
    if (rendersAsMath(source)) continue
    replace(node)
  }
  return root
}

// Model-HTML policy: markdown-it passes raw HTML through
// (html: true), so anything that could phish (forms, inputs), restyle the page (<style>), or
// impersonate our own markup (data-* hooks such as data-quote-root) is removed here.
const FORBID_TAGS = [
  'form', 'textarea', 'select', 'option', 'optgroup', 'datalist', 'fieldset', 'output',
  'style', 'template', 'link', 'meta', 'base', 'dialog', 'script', 'iframe', 'object', 'embed',
  'foreignObject', 'animate', 'animateTransform', 'animateMotion', 'mpath', 'set',
]
const FORBID_ATTR = [
  'action', 'formaction', 'formmethod', 'formtarget', 'formenctype', 'formnovalidate',
  'enctype', 'method', 'autocomplete', 'autofocus', 'name', 'form', 'contenteditable',
]

const SANITIZE_OPTIONS = {
  USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
  FORBID_TAGS,
  FORBID_ATTR,
  ALLOW_DATA_ATTR: false,
  ADD_ATTR: ['target'],
}

/** Task lists render `<input type="checkbox">`; every other input is dropped, checkboxes are read-only. */
function restrictInput(node, data) {
  if (data.tagName !== 'input') return
  if (String(node.getAttribute('type') || '').toLowerCase() !== 'checkbox') node.remove()
  else node.setAttribute('disabled', '')
}

/** Links leave the workspace in a new tab without handing it window.opener. */
function externalLinks(node) {
  if (node.tagName !== 'A' || !node.hasAttribute('href')) return
  if (node.getAttribute('href').startsWith('#')) {
    node.removeAttribute('target')
    return
  }
  node.setAttribute('target', '_blank')
  node.setAttribute('rel', 'noopener noreferrer nofollow')
}

/** Normalize failed KaTeX output, then sanitize rendered Markdown. */
export function sanitizeMathHtml(html) {
  if (!html) return ''
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  replaceFailedMath(parsed.body)
  DOMPurify.addHook('uponSanitizeElement', restrictInput)
  DOMPurify.addHook('afterSanitizeAttributes', externalLinks)
  try {
    return DOMPurify.sanitize(parsed.body.innerHTML, SANITIZE_OPTIONS)
  } finally {
    DOMPurify.removeHook('uponSanitizeElement', restrictInput)
    DOMPurify.removeHook('afterSanitizeAttributes', externalLinks)
  }
}
