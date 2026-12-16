import { afterEach, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { markRaw, nextTick } from 'vue'
import DocumentPreview from '@/components/Workspace/DocumentPreview.vue'
import { MarkdownDocument } from '@/lib/documents/markdown.js'
import { PreviewTranslator } from '@/lib/translation/translator.js'

// The Markdown preview never instantiates the PDF.js renderer (which requires a browser canvas).
vi.mock('pdfjs-dist', () => ({}))

let wrapper, office, translator
afterEach(() => {
  wrapper?.unmount()
  translator?.destroy()
  office?.destroy()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function openPreview() {
  const text = 'Read this introductory paragraph first.'
  office = markRaw(await MarkdownDocument.render({ arrayBuffer: async () => new TextEncoder().encode(text).buffer }))
  // jsdom has no layout; position a single section in the visible preview.
  vi.spyOn(office, 'layout').mockReturnValue({
    width: 640, height: 144, pages: [{ left: 40, top: 32, width: 560, height: 80 }],
  })
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(720)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600)
  const view = markRaw({ kind: 'md', office })
  translator = markRaw(new PreviewTranslator({
    sessionId: 'lesson', document: view,
    translate: async (_id, { blocks, target }) => ({
      complete: true, blocks: blocks.map(({ id }) => ({ id, status: 'translated', text: target === 'fr' ? 'Présentation' : '章节介绍' })),
    }),
  }))
  translator.configure({ source: 'en', target: 'zh-Hans' })
  await translator.check()
  const requests = vi.spyOn(translator, 'request')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('requestAnimationFrame', callback => setTimeout(() => callback(performance.now() + 300), 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  wrapper = mount(DocumentPreview, {
    attachTo: document.body,
    props: { document: view, workspace: { currentPage: 1 }, translator, translation: { showOriginal: true, sourceLanguage: 'en', targetLanguage: 'zh-Hans' } },
  })
  await nextTick()
  translator.setEnabled(true)
  await nextTick()
  await vi.advanceTimersByTimeAsync(300)
  expect(wrapper.get('.office-translation p').text()).toBe('章节介绍')
  return requests
}

it('stops scheduling at rest and requests the same visible section once after a language change', async () => {
  const requests = await openPreview()
  await vi.advanceTimersByTimeAsync(1500)
  expect(requests).toHaveBeenCalledTimes(1)
  translator.configure({ source: 'en', target: 'fr' })
  await nextTick()
  await vi.advanceTimersByTimeAsync(1500)
  expect(wrapper.get('.office-translation p').text()).toBe('Présentation')
  expect(requests).toHaveBeenCalledTimes(2)
})

it.each(['translation', 'original'])('re-resolves a %s quote after scrolling and only retains the original range', async layer => {
  await openPreview()
  const translated = layer === 'translation'
  const root = wrapper.get(translated ? '[data-quote-layer="translation"]' : '[data-quote-root]:not([data-quote-layer])').element
  const text = translated ? '章节介绍' : 'Read this'
  const createRange = document.createRange.bind(document)
  const measured = vi.fn(() => new DOMRect(100, 100, 80, 20))
  vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), { getBoundingClientRect: measured }))
  const result = wrapper.vm.revealQuote({ kind: 'page', page: 1, start: 0, length: text.length, text, ...(translated ? { layer } : {}) })
  await vi.advanceTimersByTimeAsync(16)
  expect(measured).toHaveBeenCalled()
  // The live layer disappears after measuring the quote but before the second scroll finishes.
  if (translated) translator.setEnabled(false)
  else root.removeAttribute('data-quote-root')
  await nextTick()
  await vi.advanceTimersByTimeAsync(16)
  if (translated) expect(await result).toBeNull()
  else expect((await result).toString()).toBe(text)
})
