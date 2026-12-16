import { describe, expect, it } from 'vitest'
import {
  composeInput, offsetWithin, QUOTE_MAX_LENGTH, quoteFromSelection, quoteLabel, rangeFromOffsets, resolveQuote, sameQuote, storedQuotes,
} from '@/lib/learning/quotes.js'

function quoteRoot(text, { kind = 'page', page = '2', message } = {}) {
  const root = document.createElement('div')
  root.dataset.quoteRoot = ''
  root.dataset.quoteKind = kind
  root.dataset.quotePage = page
  if (message) root.dataset.quoteMessage = message
  root.textContent = text
  return root
}

function select(startContainer, startOffset, endContainer, endOffset) {
  const selection = window.getSelection()
  const range = document.createRange()
  range.setStart(startContainer, startOffset)
  range.setEnd(endContainer, endOffset)
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

describe('quoteLabel', () => {
  it('keeps short labels and collapses whitespace to one line', () => {
    expect(quoteLabel('')).toBe('')
    expect(quoteLabel('短句')).toBe('短句')
    expect(quoteLabel('  第一行\n\n第二行\t结尾  ')).toBe('第一行 第二行 结尾')
  })

  it('shows the first 20 characters followed by an ellipsis, counting code points', () => {
    expect(quoteLabel('一'.repeat(20))).toBe('一'.repeat(20))
    expect(quoteLabel('一'.repeat(21))).toBe(`${'一'.repeat(20)}…`)
    // Surrogate pairs are one character each, not two UTF-16 units.
    expect(quoteLabel('😀'.repeat(21))).toBe(`${'😀'.repeat(20)}…`)
  })
})

describe('composeInput', () => {
  const quotes = [
    { id: 'q1', text: '原文一', kind: 'page', page: 2, start: 0, length: 3 },
    { id: 'q2', text: '讲解二', kind: 'explanation', page: 3, messageId: 'm1', start: 1, length: 3 },
  ]

  it('passes the question through when there is nothing quoted', () => {
    expect(composeInput('问题', [])).toBe('问题')
    expect(composeInput('问题', undefined)).toBe('问题')
  })

  it('numbers quotes before the question and names the source kind and page', () => {
    expect(composeInput('问题', quotes)).toBe(
      '【引用 1 · 第 2 页讲义原文】\n原文一\n\n【引用 2 · 第 3 页讲解】\n讲解二\n\n【问题】\n问题',
    )
  })

  it('names a quote of the translated page as the translation', () => {
    expect(composeInput('问题', [{ id: 'q3', text: '译文', kind: 'page', page: 2, start: 0, length: 2, layer: 'translation' }]))
      .toBe('【引用 1 · 第 2 页讲义译文】\n译文\n\n【问题】\n问题')
  })

  it('names a quoted chat answer as an earlier answer, without a page', () => {
    expect(composeInput('问题', [{ id: 'q4', text: '之前说的', kind: 'answer', page: 2, messageId: 'a1', start: 0, length: 4 }]))
      .toBe('【引用 1 · 之前的回答】\n之前说的\n\n【问题】\n问题')
  })

  it('turns a selection in a finished answer into an answer quote resolved by its message', () => {
    const first = quoteRoot('第一条回答的正文', { kind: 'answer', message: 'a1' })
    const second = quoteRoot('第二条回答的正文', { kind: 'answer', message: 'a2' })
    const boundary = document.createElement('div')
    boundary.append(first, second)
    document.body.append(boundary)
    const quote = quoteFromSelection(select(second.firstChild, 3, second.firstChild, 5), boundary)
    expect(quote).toMatchObject({ kind: 'answer', page: 2, messageId: 'a2', start: 3, length: 2, text: '回答' })
    expect(resolveQuote(boundary, quote).toString()).toBe('回答')
    boundary.remove()
  })
})

describe('sameQuote', () => {
  const quote = { kind: 'page', page: 2, start: 3, length: 4 }

  it('compares the source position, not the text copy', () => {
    expect(sameQuote(quote, { ...quote, text: '不同文字' })).toBe(true)
    expect(sameQuote(quote, { ...quote, start: 4 })).toBe(false)
    expect(sameQuote(quote, { ...quote, page: 3 })).toBe(false)
    expect(sameQuote(quote, { ...quote, length: 5 })).toBe(false)
    expect(sameQuote(quote, { ...quote, kind: 'explanation', messageId: 'm' })).toBe(false)
    expect(sameQuote(quote, { ...quote, layer: 'translation' })).toBe(false)
  })

  it('distinguishes explanation records by their message id', () => {
    const explanation = { kind: 'explanation', page: 2, messageId: 'm1', start: 0, length: 1 }
    expect(sameQuote(explanation, { ...explanation })).toBe(true)
    expect(sameQuote(explanation, { ...explanation, messageId: 'm2' })).toBe(false)
  })
})

describe('offsets inside a quote root', () => {
  function root() {
    const element = document.createElement('div')
    element.innerHTML = '<p>第一段文字</p><p>second <b>segment</b></p>'
    document.body.append(element)
    return element
  }

  it('round-trips offsets across multiple text nodes', () => {
    const element = root()
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const nodes = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node)
    expect(nodes).toHaveLength(3)
    const full = nodes.map(node => node.data).join('')
    expect(full).toBe('第一段文字second segment')
    expect(offsetWithin(element, nodes[1], 2)).toBe(7)

    for (const [start, length] of [[0, 5], [3, 2], [5, 7], [11, 8], [full.length - 1, 1]]) {
      const range = rangeFromOffsets(element, start, length)
      expect(range.toString()).toBe(full.slice(start, start + length))
      expect(offsetWithin(element, range.startContainer, range.startOffset)).toBe(start)
      expect(offsetWithin(element, range.endContainer, range.endOffset)).toBe(start + length)
    }
  })

  it('reports a range that no longer exists', () => {
    const element = root()
    expect(rangeFromOffsets(element, 1000, 1)).toBeNull()
  })

  it('clips a selection that ends outside the root it started in', () => {
    const boundary = document.createElement('main')
    const first = quoteRoot('第一页文字', { page: '2' })
    const second = quoteRoot('第二页文字', { page: '3' })
    boundary.append(first, second)
    document.body.append(boundary)

    const quote = quoteFromSelection(select(first.firstChild, 2, second.firstChild, 2), boundary)
    expect(quote).toMatchObject({ text: '页文字', kind: 'page', page: 2, start: 2, length: 3 })
    expect(quote.id).toEqual(expect.any(String))
    expect(quote.messageId).toBeUndefined()
  })

  it('reads the explanation message id and caps the stored text', () => {
    const boundary = document.createElement('main')
    const root = quoteRoot('讲解正文', { kind: 'explanation', page: '4', message: 'message-1' })
    const long = quoteRoot('x'.repeat(700), { page: '5' })
    boundary.append(root, long)
    document.body.append(boundary)

    expect(quoteFromSelection(select(root.firstChild, 0, root.firstChild, 4), boundary))
      .toMatchObject({ text: '讲解正文', kind: 'explanation', page: 4, messageId: 'message-1' })
    const clipped = quoteFromSelection(select(long.firstChild, 0, long.firstChild, 700), boundary)
    expect(clipped.text).toHaveLength(QUOTE_MAX_LENGTH)
    expect(clipped.length).toBe(700)
  })

  it('separates words that sit on different lines or paragraphs while offsets stay text-only', () => {
    const boundary = document.createElement('main')
    const root = quoteRoot('', { page: '2' })
    // pdf.js 文字层：每行一个 span，行尾 <br>；Word：每段一个 <p>。
    root.innerHTML = '<span>Lesson Page 2</span><br><span>Derivation</span><p>next</p>'
    boundary.append(root)
    document.body.append(boundary)

    const quote = quoteFromSelection(select(root.firstChild.firstChild, 7, root.querySelector('p').firstChild, 4), boundary)
    expect(quote.text).toBe('Page 2 Derivation next')
    expect(quote.start).toBe(7)
    expect(quote.length).toBe('Page 2Derivationnext'.length)
    expect(rangeFromOffsets(root, quote.start, quote.length).toString()).toBe('Page 2Derivationnext')
  })

  it('ignores collapsed selections and selections outside a quote root', () => {
    const boundary = document.createElement('main')
    const root = quoteRoot('第一页文字')
    const plain = document.createElement('p')
    plain.textContent = '普通文字'
    boundary.append(root, plain)
    document.body.append(boundary)

    expect(quoteFromSelection(select(root.firstChild, 2, root.firstChild, 2), boundary)).toBeNull()
    expect(quoteFromSelection(select(plain.firstChild, 0, plain.firstChild, 2), boundary)).toBeNull()
    const outside = document.createElement('div')
    document.body.append(outside)
    expect(quoteFromSelection(select(root.firstChild, 0, root.firstChild, 2), outside)).toBeNull()
  })
})

describe('resolveQuote', () => {
  it('rebuilds the saved range from the page root', () => {
    const boundary = document.createElement('main')
    boundary.append(quoteRoot('第一页文字第二行', { page: '2' }))
    document.body.append(boundary)

    expect(resolveQuote(boundary, { kind: 'page', page: 2, start: 2, length: 3 }).toString()).toBe('页文字')
    expect(resolveQuote(boundary, { kind: 'page', page: 1, start: 0, length: 2 })).toBeNull()
    expect(resolveQuote(boundary, { kind: 'explanation', page: 2, messageId: 'missing', start: 0, length: 2 })).toBeNull()
  })

  it('selects the explanation card by its message id', () => {
    const boundary = document.createElement('main')
    boundary.append(
      quoteRoot('讲义', { kind: 'page', page: '2' }),
      quoteRoot('讲解正文', { kind: 'explanation', page: '2', message: 'm1' }),
    )
    document.body.append(boundary)

    expect(resolveQuote(boundary, { kind: 'explanation', page: 2, messageId: 'm1', start: 1, length: 2 }).toString()).toBe('解正')
    expect(resolveQuote(boundary, { kind: 'page', page: 2, start: 0, length: 2 }).toString()).toBe('讲义')
  })

  it('rejects a stale translation at the same offsets, but accepts the source again when restored', () => {
    const boundary = document.createElement('main')
    const root = quoteRoot('signal')
    root.dataset.quoteLayer = 'translation'
    boundary.append(root)
    document.body.append(boundary)
    const selected = () => quoteFromSelection(select(root.firstChild, 0, root.firstChild, 6), boundary)
    const previous = selected()
    root.textContent = 'señal!'
    const current = selected()
    expect(sameQuote(previous, current)).toBe(false)
    expect(sameQuote(current, selected())).toBe(true)
    expect(resolveQuote(boundary, previous)).toBeNull()
    expect(resolveQuote(boundary, current).toString()).toBe('señal!')
    root.textContent = 'signal'
    expect(resolveQuote(boundary, previous).toString()).toBe('signal')
    expect(resolveQuote(boundary, current)).toBeNull()
    boundary.remove()
  })

  it('checks the entire translated selection after storage even when only the suffix beyond the model limit changes', () => {
    const boundary = document.createElement('main')
    const root = quoteRoot('')
    root.dataset.quoteLayer = 'translation'
    const prefix = 'x'.repeat(QUOTE_MAX_LENGTH)
    root.innerHTML = `<pre>${prefix}</pre><p>原有译文</p>`
    boundary.append(root)
    document.body.append(boundary)
    const selected = () => quoteFromSelection(select(root.firstChild.firstChild, 0, root.lastChild.firstChild, 4), boundary)
    const [saved] = storedQuotes([selected()])
    expect(saved.text).toBe(prefix)
    expect(saved.translationHash).toMatch(/^[0-9a-f]{16}$/)
    expect(composeInput('问题', [saved])).toBe(`【引用 1 · 第 2 页讲义译文】\n${prefix}\n\n【问题】\n问题`)
    expect(sameQuote(saved, selected())).toBe(true)
    expect(resolveQuote(boundary, saved).toString()).toBe(`${prefix}原有译文`)
    const legacy = { ...saved }
    delete legacy.translationHash
    expect(resolveQuote(boundary, legacy).toString()).toBe(`${prefix}原有译文`)
    root.lastChild.textContent = '新版译文'
    const current = selected()
    expect(current.text).toBe(saved.text)
    expect(current.length).toBe(saved.length)
    expect(sameQuote(saved, current)).toBe(false)
    expect(resolveQuote(boundary, saved)).toBeNull()
    expect(resolveQuote(boundary, current).toString()).toBe(`${prefix}新版译文`)
    root.lastChild.textContent = '原有译文'
    expect(resolveQuote(boundary, saved).toString()).toBe(`${prefix}原有译文`)
    boundary.remove()
  })

  it('uses the same whitespace, paragraph and storage limits for selecting and validating a translated range', () => {
    const boundary = document.createElement('main')
    const root = quoteRoot('')
    root.dataset.quoteLayer = 'translation'
    root.innerHTML = `<p>First   line</p><p>${'b'.repeat(QUOTE_MAX_LENGTH)}</p>`
    boundary.append(root)
    document.body.append(boundary)
    const text = root.lastChild.firstChild
    const quote = quoteFromSelection(select(root.firstChild.firstChild, 0, text, text.length), boundary)
    expect(quote.text).toBe(`First line ${'b'.repeat(QUOTE_MAX_LENGTH - 11)}`)
    expect(resolveQuote(boundary, quote).toString()).toBe(root.textContent)
    root.firstChild.textContent = 'Other   line'
    expect(resolveQuote(boundary, quote)).toBeNull()
    boundary.remove()
  })

  it('keeps the original page and its translation apart', () => {
    const boundary = document.createElement('main')
    const translation = quoteRoot('信号与系统', { page: '2' })
    translation.dataset.quoteLayer = 'translation'
    boundary.append(translation, quoteRoot('Signals and systems', { page: '2' }))
    document.body.append(boundary)

    expect(resolveQuote(boundary, { kind: 'page', page: 2, start: 0, length: 7 }).toString()).toBe('Signals')
    expect(resolveQuote(boundary, { kind: 'page', page: 2, start: 0, length: 2, layer: 'translation', text: '信号' }).toString()).toBe('信号')
    const text = translation.firstChild
    expect(quoteFromSelection(select(text, 3, text, 5), boundary)).toMatchObject({ text: '系统', page: 2, start: 3, length: 2, layer: 'translation' })
  })
})
