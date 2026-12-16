// 翻译时原样保留的公式：只认明确配对的 LaTeX 定界符与明确的 TeX 命令，不做模糊猜测。
// 结构化公式（KaTeX / MathML 等 DOM 元素）由各翻译视图在结构层跳过，不会进入这里。
//
// - 始终保护：$...$、$$...$$、\(...\)、\[...\]，以及 \frac{a}{b}、\alpha、x^{2} 这类明确的 TeX。
//   落单的 $、货币（$100、价格 $5 和 $10）与普通括号不算公式。
// - 「翻译时过滤公式」开关只额外跳过整段就是公式、没有自然语言说明的文本（如 x^2+y^2=1）；
//   带说明文字的段落照常翻译，其中明确的公式片段仍原样保留。
// 本文件不引用其它模块：前端测试与翻译调度都直接导入它。

/** 中日韩文字与全角标点：公式里没有这些（\text{中文} 由明确命令包围，不受影响）。 */
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/
/** 纯公式里允许出现的多字母单词（函数名）；其余多字母单词都视为自然语言。 */
const FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'gcd', 'lcm', 'mod', 'deg', 'arg', 'sgn',
])
/**
 * 常见的 TeX 命令：表外命令须有完整的花括号参数或上下标，
 * 避免把 Windows 路径（\Users、\Documents）或转义字符当成公式。
 */
const TEX_COMMANDS = new Set([
  'sum', 'prod', 'int', 'iint', 'iiint', 'oint', 'lim', 'limsup', 'liminf',
  'left', 'right', 'cdot', 'times', 'div', 'pm', 'mp', 'le', 'leq', 'ge', 'geq', 'ne', 'neq', 'approx', 'equiv', 'sim',
  'simeq', 'propto', 'infty', 'partial', 'nabla', 'forall', 'exists', 'neg', 'land', 'lor', 'mid', 'nmid', 'in', 'notin',
  'ni', 'subset', 'supset', 'subseteq', 'supseteq', 'cup', 'cap', 'setminus', 'emptyset', 'to', 'rightarrow', 'leftarrow',
  'leftrightarrow', 'Rightarrow', 'Leftarrow', 'mapsto', 'because', 'therefore', 'angle', 'triangle', 'parallel', 'perp',
  'quad', 'qquad', 'space', 'ldots', 'cdots', 'vdots', 'ddots', 'over', 'brack',
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta', 'iota', 'kappa', 'lambda',
  'mu', 'nu', 'xi', 'omicron', 'pi', 'varpi', 'rho', 'varrho', 'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi',
  'chi', 'psi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega',
])

/** `index` 处的字符没有被反斜杠转义（前面有奇数个反斜杠即为转义）。 */
function unescaped(source, index) {
  let escapes = 0
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor--) escapes++
  return escapes % 2 === 0
}

/** `start` 处是 `{`，返回配对的 `}` 之后的下标；不配对或跨行时返回 -1。 */
function balanced(source, start) {
  let depth = 0
  for (let index = start; index < source.length; index++) {
    if (source[index] === '\\') { index++; continue }
    if (source[index] === '{') depth++
    else if (source[index] === '}') {
      depth--
      if (depth === 0) return index + 1
    } else if (source[index] === '\n') return -1
  }
  return -1
}

/** Inline dollar math must be non-empty and not merely a currency amount. */
function mathSource(value) {
  const text = value.trim()
  return !!text && !/[\n\r]/.test(text) && !/^[\d\s.,]+$/.test(text)
}

/**
 * 内联 `$...$` 的收尾（`from` 为开头的 `$` 之后）：开头的 `$` 后不能是空白，收尾的 `$` 前不能是空白、
 * 后不能紧跟数字（`价格 $5 和 $10` 不是公式）。返回收尾 `$` 的下标，找不到时返回 -1。
 */
function closingDollar(source, from) {
  if (from >= source.length || /\s/.test(source[from])) return -1
  for (let at = from; at < source.length; at++) {
    if (source[at] === '\n') return -1
    if (source[at] !== '$' || !unescaped(source, at)) continue
    // The first unescaped dollar must close this span or start a new candidate (e.g. $5 ... $x$).
    if (source[at + 1] === '$' || /\s/.test(source[at - 1]) || /\d/.test(source[at + 1])) return -1
    if (!mathSource(source.slice(from, at))) return -1
    return at
  }
  return -1
}

const TWO_ARGUMENTS = new Set(['frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'overset', 'underset'])
const OPTIONAL_ARGUMENT = new Set(['sqrt', 'cfrac', 'xrightarrow', 'xleftarrow'])
const ONE_ARGUMENT = new Set([
  'sqrt', 'xrightarrow', 'xleftarrow', 'operatorname', 'mathrm', 'mathbf', 'mathit', 'mathcal', 'mathbb', 'mathsf', 'mathtt', 'mathfrak', 'vec',
  'hat', 'bar', 'dot', 'ddot', 'tilde', 'overline', 'underline', 'overbrace', 'underbrace', 'text', 'textbf',
  'textit', 'textrm', 'ce', 'pu', 'end', 'hspace',
])

function skipSpace(source, index) {
  while (/\s/.test(source[index])) index++
  return index
}

/** Square brackets in a braced group or escaped with a backslash do not close an optional argument. */
function optionalArgumentEnd(source, start) {
  for (let index = start + 1; index < source.length; index++) {
    if (source[index] === '\\') index++
    else if (source[index] === ']') return index + 1
    else if (source[index] === '{') {
      const end = balanced(source, index)
      if (end < 0) break
      index = end - 1
    }
  }
  return -1
}

const CONTROL_TOKEN = /\\(?:[A-Za-z]+|\S)/uy

/** A mandatory math argument can be a group, one control sequence, or one ordinary token (`\frac12`, `\sqrt[3]x`). */
function argumentEnd(source, start, remaining) {
  if (start >= source.length) return -1
  if (source[start] === '{') return balanced(source, start)
  if (source[start] === '\\') {
    CONTROL_TOKEN.lastIndex = start
    return CONTROL_TOKEN.test(source) ? CONTROL_TOKEN.lastIndex : -1
  }
  const token = String.fromCodePoint(source.codePointAt(start))
  if (!/[\p{L}\p{N}\p{Sm}]/u.test(token)) return -1
  // A separate word after an incomplete command is prose; an attached token (`\sqrt[3]xy`) is just x.
  if (/\s/.test(source[start - 1]) && start + remaining < source.length
    && /^[A-Za-z]+$/.test(source.slice(start, start + remaining + 1))) return -1
  return start + token.length
}

// Only consume arguments declared by the environment. A following group may instead be the first cell or prose.
const ENVIRONMENT_ARGUMENTS = new Map([
  ['array', '[{'], ['tabular', '[{'], ['tabular*', '{[{'], ['alignedat', '[{'], ['alignat', '{'], ['alignat*', '{'],
  ['aligned', '['], ['gathered', '['],
])

function environmentEnd(source, cursor) {
  const start = skipSpace(source, cursor)
  if (source[start] !== '{') return cursor
  const end = balanced(source, start)
  if (end < 0) return cursor
  const environment = source.slice(start + 1, end - 1)
  cursor = end
  for (const opener of ENVIRONMENT_ARGUMENTS.get(environment) ?? '') {
    const next = skipSpace(source, cursor)
    if (opener === '[' && source[next] !== '[') continue
    if (source[next] !== opener) break
    const after = opener === '[' ? optionalArgumentEnd(source, next) : balanced(source, next)
    if (after < 0) break
    cursor = after
  }
  return cursor
}

/** `start` 处是反斜杠：明确的 TeX 命令（\frac{a}{b}、\alpha、\sum_{i=1}^{n}）结束时返回下标，否则返回 0。 */
function texCommand(source, start) {
  const match = /^\\([A-Za-z]{2,})/.exec(source.slice(start, start + 40))
  if (!match) return 0
  const name = match[1]
  const commandEnd = start + match[0].length
  let cursor = commandEnd
  if (name === 'begin') return environmentEnd(source, cursor)
  const required = TWO_ARGUMENTS.has(name) ? 2 : ONE_ARGUMENT.has(name) ? 1 : 0
  for (let i = 0; i < required; i++) {
    let next = skipSpace(source, cursor)
    if (!i && source[next] === '[' && OPTIONAL_ARGUMENT.has(name)) {
      const end = optionalArgumentEnd(source, next)
      if (end < 0) break
      next = skipSpace(source, end)
    }
    if (name === 'end' && source[next] !== '{') break
    const end = argumentEnd(source, next, required - i)
    if (end < 0) break
    cursor = end
  }
  if (!required) {
    while (source[cursor] === '{') {
      const end = balanced(source, cursor)
      if (end < 0) break
      cursor = end
    }
  }
  for (;;) {
    const next = skipSpace(source, cursor)
    if (source[next] !== '^' && source[next] !== '_') break
    const end = argumentEnd(source, skipSpace(source, next + 1), 1)
    if (end < 0) break
    cursor = end
  }
  if (!required && cursor === commandEnd && !TEX_COMMANDS.has(name) && !FUNCTIONS.has(name)) return 0
  return cursor
}

/**
 * 文本里明确的公式区间（按出现顺序、互不重叠）。
 * @param {string} value
 * @returns {{ start: number, end: number, text: string }[]}
 */
export function mathSpans(value) {
  const source = String(value ?? '')
  const spans = []
  const push = (start, end) => spans.push({ start, end, text: source.slice(start, end) })
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (char === '\\') {
      if (!unescaped(source, index)) {
        index += 2
        continue
      }
      const next = source[index + 1]
      if (next === '$') {
        index += 2
        continue
      }
      if (next === '(' || next === '[') {
        const closing = next === '(' ? '\\)' : '\\]'
        let at = source.indexOf(closing, index + 2)
        while (at !== -1 && !unescaped(source, at)) at = source.indexOf(closing, at + 2)
        const content = at === -1 ? '' : source.slice(index + 2, at)
        if (at !== -1 && content.trim()) {
          push(index, at + 2)
          index = at + 2
          continue
        }
        index += 2
        continue
      }
      const end = texCommand(source, index)
      if (end) {
        push(index, end)
        index = end
        continue
      }
      index += 1
      continue
    }
    if (char === '$') {
      if (!unescaped(source, index)) {
        index += 1
        continue
      }
      if (source[index + 1] === '$') {
        let at = source.indexOf('$$', index + 2)
        while (at !== -1 && !unescaped(source, at)) at = source.indexOf('$$', at + 2)
        if (at !== -1 && source.slice(index + 2, at).trim()) {
          push(index, at + 2)
          index = at + 2
          continue
        }
        index += 2
        continue
      }
      const end = closingDollar(source, index + 1)
      if (end !== -1) {
        push(index, end + 1)
        index = end + 1
        continue
      }
      index += 1
      continue
    }
    // 带花括号的上下标（x^{2}、a_{i}）是明确的 TeX 片段；不带括号的 x^2 留给整段纯公式判断，不在这里猜。
    if (/[A-Za-z0-9]/.test(char) && (source[index + 1] === '^' || source[index + 1] === '_') && source[index + 2] === '{') {
      const end = balanced(source, index + 2)
      if (end > 0) {
        push(index, end)
        index = end
        continue
      }
    }
    index += 1
  }
  return spans
}

/**
 * 把文本拆成「公式片段」与「文字片段」，拼起来与原文完全一致。
 * @param {string} value
 * @returns {{ math: boolean, text: string }[]}
 */
export function formulaSegments(value) {
  const source = String(value ?? '')
  const spans = mathSpans(source)
  if (!spans.length) return [{ math: false, text: source }]
  const segments = []
  let cursor = 0
  for (const span of spans) {
    if (span.start > cursor) segments.push({ math: false, text: source.slice(cursor, span.start) })
    segments.push({ math: true, text: span.text })
    cursor = span.end
  }
  if (cursor < source.length) segments.push({ math: false, text: source.slice(cursor) })
  return segments
}

/**
 * 整段就是公式（高置信度、保守）：没有汉字、没有句子标点、多字母单词只允许函数名，
 * 且至少有一个数学信号（关系符 / 上下标 / 运算符 / 数字）。带自然语言说明的段落一律返回 false。
 * @param {string} value
 */
export function isPureFormula(value, segments = formulaSegments(value)) {
  const source = String(value ?? '').trim()
  if (!source || CJK.test(source) || /[\n\r;?!"'“”‘’]/.test(source)) return false
  const plain = segments.map(segment => segment.math ? 'x' : segment.text).join('')
  // Only a mathematical alphabet is admitted; punctuation, paths, labels and ordinary words stay translatable.
  if (!/^[A-Za-z\p{Script=Greek}\d\s+\-*/=<>≤≥≠≈±×÷^_²³.,()[\]{}|]+$/u.test(plain)) return false
  for (const match of plain.matchAll(/[A-Za-z]{2,}/g)) {
    if (FUNCTIONS.has(match[0].toLowerCase())) continue
    // A compact product such as mc^2 is unambiguous enough; standalone two-letter words (is, at, no) are not.
    if (match[0].length !== 2 || !/[^A-Za-z]/.test(plain[match.index - 1] ?? '') || !/[\^_²³]/.test(plain[match.index + 2] ?? '')) return false
  }
  if (!/[A-Za-z\p{Script=Greek}]/u.test(plain)) return false
  if (/^[+*/=<>]|[+*/=<>-]$/.test(plain)) return false
  return /[=<>≤≥≠≈^_²³]/.test(plain) || segments.some(segment => segment.math)
}

/**
 * 一块文本的翻译计划：是否整块保持原文，以及公式/文字片段的划分。
 * - 整段只有一个（或几个相连的）明确公式：始终保持原文（LaTeX 始终受保护）。
 * - 「翻译时过滤公式」开启时，整段纯公式（x^2+y^2=1）也保持原文；关闭时照常翻译。
 * @param {string} value
 * @param {{ filterFormula?: boolean }} [options]
 * @returns {{ keepOriginal: boolean, pure: boolean, segments: { math: boolean, text: string }[] }}
 */
export function planFormula(value, { filterFormula = false } = {}) {
  const segments = formulaSegments(value)
  const pure = isPureFormula(value, segments)
  const mathOnly = segments.some(segment => segment.math) && segments.every(segment => segment.math || !segment.text.trim())
  const keepOriginal = mathOnly || (filterFormula === true && pure)
  return { keepOriginal, pure, segments }
}
