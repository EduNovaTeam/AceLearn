/** Normalize complete LaTeX delimiters before Markdown consumes their escapes.
 * Stored model output stays unchanged; code and ordinary brackets stay literal.
 */
export function normalizeMathDelimiters(source, omitIncompleteMath = false, streaming = false) {
  let output = ''
  let index = 0
  while (index < source.length) {
    if (index === 0 || source[index - 1] === '\n') {
      if (omitIncompleteMath && streaming && /^ {0,3}(?:`{1,2}|~{1,2})$/.test(source.slice(index))) break
      const indentedCode = /^(?: {4}|\t)[^\n]*(?:\n|$)/.exec(source.slice(index))
      if (indentedCode) {
        output += indentedCode[0]
        index += indentedCode[0].length
        continue
      }
      const fence = /^( {0,3})(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(source.slice(index))
      if (fence) {
        // The language tag itself can arrive in several chunks.
        if (omitIncompleteMath && streaming && !fence[0].endsWith('\n')) break
        const openingEnd = index + fence[0].length
        const closing = new RegExp(`^ {0,3}${fence[2][0]}{${fence[2].length},}[ \\t]*\\r?$`, 'gm')
        closing.lastIndex = openingEnd
        const match = closing.exec(source)
        const mathFence = /^math(?:\s|$)/i.test(fence[0].slice(fence[1].length + fence[2].length).trim())
        if (omitIncompleteMath && mathFence && !match) break
        const end = match ? match.index + match[0].length : source.length
        output += source.slice(index, end)
        index = end
        continue
      }
    }
    if (source[index] === '`') {
      let length = 1
      while (source[index + length] === '`') length++
      const closing = new RegExp(`(?<!\x60)\x60{${length}}(?!\x60)`, 'g')
      closing.lastIndex = index + length
      const match = closing.exec(source)
      const end = match ? match.index + length : index + length
      output += source.slice(index, end)
      index = end
      continue
    }
    if (source[index] === '\\' && source[index + 1] === '\\') {
      output += '\\\\'
      index += 2
      continue
    }
    if (source[index] === '\\' && source[index + 1] === '$') {
      output += source.slice(index, index + 2)
      index += 2
      continue
    }
    // Do not expose half of a potential \( or \[ delimiter between chunks.
    if (omitIncompleteMath && streaming && source[index] === '\\' && index + 1 === source.length) break
    if (source[index] === '$') {
      const delimiter = source[index + 1] === '$' ? '$$' : '$'
      let end = source.indexOf(delimiter, index + delimiter.length)
      while (end !== -1) {
        let escapes = 0
        for (let cursor = end - 1; cursor >= 0 && source[cursor] === '\\'; cursor--) escapes++
        if (escapes % 2 === 0 && (delimiter === '$$' || source[end + 1] !== '$' && source[end - 1] !== '$')) break
        end = source.indexOf(delimiter, end + delimiter.length)
      }
      if (end !== -1) {
        output += source.slice(index, end + delimiter.length)
        index = end + delimiter.length
        continue
      }
      if (omitIncompleteMath) break
    }
    if (source[index] === '\\' && (source[index + 1] === '(' || source[index + 1] === '[')) {
      const display = source[index + 1] === '['
      const delimiter = display ? '\\]' : '\\)'
      let end = source.indexOf(delimiter, index + 2)
      while (end !== -1) {
        let escapes = 0
        for (let cursor = end - 1; cursor >= 0 && source[cursor] === '\\'; cursor--) escapes++
        if (escapes % 2 === 0) break
        end = source.indexOf(delimiter, end + 2)
      }
      if (end !== -1) {
        const formula = source.slice(index + 2, end).trim()
        if (formula && !formula.includes('$')) {
          output += display ? `\n\n$$\n${formula}\n$$\n\n` : `$${formula}$`
          index = end + 2
          continue
        }
        if (omitIncompleteMath) { output += '（公式未能显示）'; index = end + 2; continue }
      } else if (omitIncompleteMath) break
    }
    output += source[index++]
  }
  return output
}
