import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'

const mocks = vi.hoisted(() => ({
  message: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
  /** Handlers LearningArea passed to the selection composable (text selection itself is covered by e2e). */
  selection: null,
  /** App settings (`/api/settings`); null = not loaded, the chat limits use their defaults. */
  settings: null,
}))
vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useMessage: () => mocks.message }
})
vi.mock('@/composables/useQuoteSelection.js', async () => {
  const { ref } = await import('vue')
  return {
    useQuoteSelection: (_root, handlers) => {
      mocks.selection = handlers
      return { action: ref(null), confirm: vi.fn(), quoteCurrent: vi.fn(), dismiss: vi.fn() }
    },
  }
})
vi.mock('@/composables/useAppSettings.js', async () => {
  const { readonly, ref } = await import('vue')
  mocks.settings = ref(null)
  return { useAppSettings: () => ({ settings: readonly(mocks.settings) }) }
})
// 文件预览依赖 pdf.js 与真实布局，由 e2e 覆盖；这里只观察 LearningArea 传给它的
// 状态和它抛出的聚焦/讲解事件。
vi.mock('@/components/Workspace/DocumentPreview.vue', () => ({
  default: {
    name: 'DocumentPreviewStub',
    props: ['workspace', 'title', 'document', 'explained', 'explainable', 'disabled'],
    emits: ['explain', 'focus', 'rendered'],
    setup(props, { expose }) {
      expose({ revealPage: vi.fn(async () => true), revealQuote: vi.fn(async () => null) })
      return () => h('div', { 'data-testid': 'document-preview-stub' })
    },
  },
}))

import { locale } from '@/i18n/Index.js'
import LearningArea from '@/components/Workspace/LearningArea.vue'
import { newSession } from '@/lib/storage/learning-store.js'
import { MemoryLearningStore } from './memory-learning-store.js'
import { SessionCoordinator } from '@/lib/learning/sessions.js'
import { useExternalStore } from '@/composables/useExternalStore.js'
import * as attachments from '@/api/Attachments.js'
import RegionScreenshotOverlay from '@/components/Workspace/RegionScreenshotOverlay.vue'

beforeEach(() => {
  locale.value = 'zh-CN'
  vi.clearAllMocks()
  mocks.settings.value = null
})

const coordinators = []
const wrappers = []

async function setup() {
  const db = new MemoryLearningStore()
  const session = newSession('第一课')
  await db.create(session, {
    documentId: 'doc-1',
    fileName: '讲义.pdf',
    fileType: 'pdf',
    fileSize: 3,
    totalPages: 5,
    currentPage: 1,
  }, { blob: new Blob(['pdf']) })
  const prepare = vi.fn(async (snapshot) => ({
    currentPage: { pageNumber: snapshot.pageNumber, text: 'PDF', image: 'image' },
    nearbyPages: [],
  }))
  const coordinator = new SessionCoordinator(db, {
    load: async () => ({
      totalPages: 5,
      materials: {
        prepare,
        destroy: async () => {},
        view: { kind: 'pdf', pdf: { numPages: 5 } },
      },
    }),
    stream: vi.fn(async (_request, _signal, emit) => { emit('回答') }),
  })
  coordinators.push(coordinator)
  await coordinator.restore()
  await coordinator.open(session.id)
  return { db, coordinator, session, prepare }
}

async function mountArea(coordinator) {
  const Harness = defineComponent({
    setup() {
      const app = useExternalStore(coordinator)
      return () => h(LearningArea, { coordinator, app: app.value })
    },
  })
  const wrapper = mount(Harness, { attachTo: document.body })
  wrappers.push(wrapper)
  await nextTick()
  return wrapper
}

afterEach(async () => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  for (const coordinator of coordinators.splice(0)) coordinator.close()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const quote = (index, page = 2) => ({
  id: `q${index}`,
  text: `第 ${index} 段引用原文`,
  kind: 'page',
  page,
  start: index * 10,
  length: 6,
})
const preview = (wrapper) => wrapper.findComponent({ name: 'DocumentPreviewStub' })
const addQuote = async (item) => {
  mocks.selection.onQuote(item)
  await flushPromises()
}
const messagesOf = (coordinator) => coordinator.getSnapshot().controller.getSnapshot().messages
const phaseOf = (coordinator) => coordinator.getSnapshot().controller.getSnapshot().phase
const pendingChips = (wrapper) => wrapper.find('[data-testid="pending-quotes"]').findAll('[data-testid="quote-chip"]')

describe('LearningArea quotes', () => {
  it('sends the selected text with the question and clears the pending quotes', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)

    await addQuote(quote(1))
    expect(pendingChips(wrapper)).toHaveLength(1)

    await wrapper.find('textarea').setValue('这一页怎么理解？')
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    await flushPromises()

    const user = await vi.waitFor(() => {
      const found = messagesOf(coordinator).find((message) => message.role === 'user')
      expect(found).toBeDefined()
      return found
    })
    expect(user.content).toBe('这一页怎么理解？')
    expect(user.quotes).toHaveLength(1)
    expect(user.quotes[0].id).toBe('q1')
    expect(pendingChips(wrapper)).toHaveLength(0)
    await vi.waitFor(() => expect(phaseOf(coordinator)).toBe('idle'))
  })

  it('keeps distinct translations of the same position and sends both without duplicates', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)
    const original = { ...quote(1), text: 'signal', layer: 'translation' }
    const revised = { ...original, id: 'revised', text: 'señal!' }
    await addQuote(original)
    await addQuote(revised)
    await addQuote({ ...revised, id: 'duplicate' })
    expect(pendingChips(wrapper).map(chip => chip.get('.quote-chip-text').text())).toEqual(['signal', 'señal!'])
    await wrapper.get('textarea').setValue('比较两种译法')
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(messagesOf(coordinator)[0].quotes).toEqual([original, revised])
  })

  it('ignores duplicate selections and keeps at most four quotes', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)

    await addQuote(quote(1))
    await addQuote(quote(1))
    expect(pendingChips(wrapper)).toHaveLength(1)

    for (const index of [2, 3, 4, 5]) await addQuote(quote(index))
    expect(pendingChips(wrapper)).toHaveLength(4)
    expect(mocks.message.info).toHaveBeenCalledWith('最多引用 4 段内容，已移除最早的一段。')
    expect(wrapper.find('[data-testid="pending-quotes"]').text()).not.toContain('第 1 段引用原文')
  })

  it('follows 「设置 → 对话」: the quote limit and the courseware range sent with a question', async () => {
    mocks.settings.value = { chat: { pagesBefore: 1, pagesAfter: 3, maxScreenshots: 3, maxQuotes: 2 } }
    const { coordinator, prepare } = await setup()
    const wrapper = await mountArea(coordinator)

    for (const index of [1, 2, 3]) await addQuote(quote(index))
    expect(pendingChips(wrapper)).toHaveLength(2)
    expect(mocks.message.info).toHaveBeenCalledWith('最多引用 2 段内容，已移除最早的一段。')

    await wrapper.find('textarea').setValue('前后几页讲了什么？')
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1))
    expect(prepare.mock.calls[0][2]).toEqual({ before: 1, after: 3 })
    await vi.waitFor(() => expect(phaseOf(coordinator)).toBe('idle'))
  })

  it('removes a pending quote from its chip', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)

    await addQuote(quote(1))
    await wrapper.find('.quote-chip-remove').trigger('click')
    await flushPromises()
    expect(pendingChips(wrapper)).toHaveLength(0)
  })

  it('expands a collapsed chat panel when a quote arrives', async () => {
    const { coordinator } = await setup()
    await coordinator.setChatPanel({ collapsed: true })
    const wrapper = await mountArea(coordinator)
    expect(wrapper.find('[data-testid="chat-panel"]').classes()).toContain('collapsed')

    await addQuote(quote(1))
    expect(coordinator.getSnapshot().chatPanel.collapsed).toBe(false)
    expect(wrapper.find('[data-testid="chat-panel"]').classes()).not.toContain('collapsed')
  })

  it('shows a pending selection as the dashed draft quote', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)
    mocks.selection.onPreview(quote(1))
    await flushPromises()
    expect(wrapper.find('[data-testid="draft-quote-chip"]').exists()).toBe(true)
    mocks.selection.onPreview(null)
    await flushPromises()
    expect(wrapper.find('[data-testid="draft-quote-chip"]').exists()).toBe(false)
  })

  it('warns when the quoted text no longer exists', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)

    await addQuote(quote(1))
    await wrapper.find('[data-testid="quote-chip"] .quote-chip-open').trigger('click')
    await flushPromises()
    expect(preview(wrapper).vm.revealQuote).toHaveBeenCalledWith(expect.objectContaining({ id: 'q1', page: 2 }))
    expect(mocks.message.warning).toHaveBeenCalledWith('引用的内容已不存在。')
  })
})

describe('LearningArea conversations', () => {
  const tabsOf = wrapper => wrapper.findAll('[data-testid="chat-tab"]')
  const messageCount = wrapper => wrapper.findAll('[data-testid="message"]').length

  it('names a tab after its first question, opens new tabs from 「+」 and shows only the open conversation', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)
    expect(tabsOf(wrapper).map(tab => tab.text())).toEqual(['新对话'])

    await wrapper.find('textarea').setValue('第一个对话的问题')
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    await vi.waitFor(() => expect(phaseOf(coordinator)).toBe('idle'))
    await flushPromises()
    expect(tabsOf(wrapper).map(tab => tab.text())).toEqual(['第一个对话的问题'])
    expect(messageCount(wrapper)).toBe(2)

    await wrapper.find('[data-testid="chat-tab-new"]').trigger('click')
    await flushPromises()
    expect(tabsOf(wrapper).map(tab => tab.text())).toEqual(['第一个对话的问题', '新对话'])
    expect(tabsOf(wrapper)[1].classes()).toContain('active')
    expect(messageCount(wrapper)).toBe(0)
    expect(document.activeElement).toBe(wrapper.find('textarea').element)

    await tabsOf(wrapper)[1].find('[role="tab"]').trigger('keydown', { key: 'ArrowLeft', altKey: true })
    await flushPromises()
    expect(tabsOf(wrapper).map(tab => tab.text())).toEqual(['新对话', '第一个对话的问题'])
    expect(tabsOf(wrapper)[0].classes()).toContain('active')
    await tabsOf(wrapper)[1].find('[role="tab"]').trigger('click')
    await flushPromises()
    expect(messageCount(wrapper)).toBe(2)
    // The unused tab closes at once; the open tab stays.
    await tabsOf(wrapper)[0].find('[data-testid="chat-tab-close"]').trigger('click')
    await flushPromises()
    expect(tabsOf(wrapper).map(tab => tab.text())).toEqual(['第一个对话的问题'])
    expect(wrapper.find('[data-testid="chat-tab-close"]').exists()).toBe(false)
  })
})

describe('LearningArea explanations', () => {
  const explanationPanel = (wrapper) => wrapper.find('[data-testid="page-explanation"]')

  it('shows the focused page in the explanation panel and explains it there, out of the question thread', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)
    expect(explanationPanel(wrapper).attributes('data-page')).toBe('1')

    preview(wrapper).vm.$emit('focus', 2)
    await flushPromises()
    expect(explanationPanel(wrapper).attributes('data-page')).toBe('2')
    expect(preview(wrapper).props('explained').has(2)).toBe(false)

    await wrapper.find('[data-testid="explanation-start"]').trigger('click')
    await vi.waitFor(() => expect(phaseOf(coordinator)).toBe('idle'))
    await flushPromises()

    const messages = messagesOf(coordinator)
    expect(messages.some((message) => message.kind === 'explain' && message.pageNumber === 2)).toBe(true)
    expect(wrapper.findAll('[data-testid="message"]')).toHaveLength(0)
    expect(preview(wrapper).props('explained').has(2)).toBe(true)
    expect(explanationPanel(wrapper).find('[data-testid="explanation-message"]').text()).toContain('回答')

    // Another page: its own (empty) explanation.
    preview(wrapper).vm.$emit('focus', 3)
    await flushPromises()
    expect(explanationPanel(wrapper).find('[data-testid="explanation-empty"]').exists()).toBe(true)
  })

  it('expands a collapsed explanation panel when the preview asks for an explanation', async () => {
    const { coordinator } = await setup()
    await coordinator.setExplanationPanel({ collapsed: true })
    const wrapper = await mountArea(coordinator)
    expect(wrapper.find('[data-testid="explanation-panel"]').classes()).toContain('collapsed')

    preview(wrapper).vm.$emit('explain', 1)
    await flushPromises()
    expect(coordinator.getSnapshot().explanationPanel.collapsed).toBe(false)
    expect(wrapper.find('[data-testid="explanation-panel"]').classes()).not.toContain('collapsed')
    await vi.waitFor(() => expect(phaseOf(coordinator)).toBe('idle'))
  })

  it('explains the requested page and keeps the lecture out of the question thread', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)

    preview(wrapper).vm.$emit('explain', 2)
    await vi.waitFor(() => expect(phaseOf(coordinator)).toBe('idle'))

    const messages = messagesOf(coordinator)
    expect(messages.some((message) => message.kind === 'explain' && message.pageNumber === 2)).toBe(true)
    expect(wrapper.findAll('[data-testid="message"]')).toHaveLength(0)

    expect(preview(wrapper).props('explained')).toEqual(new Set([2]))
  })

  it('a streaming answer locks only the composer; explanations stay available', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)

    await wrapper.find('textarea').setValue('慢慢回答')
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    await nextTick()

    expect(wrapper.find('[data-testid="explanation-start"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[data-testid="composer-send"]').attributes('aria-label')).toBe('停止回答')
    await vi.waitFor(() => expect(phaseOf(coordinator)).toBe('idle'))
    expect(wrapper.find('[data-testid="composer-send"]').attributes('aria-label')).not.toBe('停止回答')
  })

  it('another page being explained leaves the focused page explainable and the composer free; the page list shows it busy', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)

    preview(wrapper).vm.$emit('explain', 2)
    await nextTick()
    expect(preview(wrapper).props('explained').has(2)).toBe(true)
    // The focused page (1) can be explained at the same time; nothing points at page 2 from the panel body.
    expect(wrapper.find('[data-testid="explanation-start"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[data-testid="explanation-elsewhere"]').exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'PageExplanation' }).props('pages').map(item => item.state))
      .toEqual(['none', 'busy', 'none', 'none', 'none'])
    expect(wrapper.find('[data-testid="composer-send"]').attributes('aria-label')).not.toBe('停止回答')
    await wrapper.find('[data-testid="explanation-start"]').trigger('click')
    await vi.waitFor(() => expect(phaseOf(coordinator)).toBe('idle'))
    expect(messagesOf(coordinator).filter(message => message.kind === 'explain' && message.role === 'assistant')
      .map(message => message.pageNumber).sort()).toEqual([1, 2])
    expect(wrapper.findComponent({ name: 'PageExplanation' }).props('pages').map(item => item.state))
      .toEqual(['done', 'done', 'none', 'none', 'none'])
  })
})

describe('LearningArea columns', () => {
  it('takes a column turned off in 「设置 → 阅读」 out of the layout, with its entry points', async () => {
    const { coordinator } = await setup()
    const wrapper = await mountArea(coordinator)
    expect(wrapper.find('[data-testid="chat-slot"]').classes()).not.toContain('retracted')
    expect(preview(wrapper).props('explainable')).toBe(true)
    expect(mocks.selection.enabled()).toBe(true)

    mocks.settings.value = { reading: { showExplanation: false, showChat: false, markdownHeadingDepth: 3, restoreLastSession: false } }
    await nextTick()
    for (const name of ['chat', 'explanation']) {
      const slot = wrapper.find(`[data-testid="${name}-slot"]`)
      expect(slot.classes()).toContain('retracted')
      expect(slot.attributes('style')).toContain('width: 0px')
    }
    // No 「讲解本页」 on the pages and no 「引用」 for a selection while their columns are off.
    expect(preview(wrapper).props('explainable')).toBe(false)
    expect(mocks.selection.enabled()).toBe(false)
  })
})

describe('LearningArea question editing', () => {
  async function editingArea(withScreenshot = false) {
    if (withScreenshot) vi.stubGlobal('deckrush', { captureRegion: vi.fn(async () => ({ mediaType: 'image/png', data: new Uint8Array([1]) })) })
    const state = await setup()
    const controller = state.coordinator.getSnapshot().controller
    await controller.send('原问题', 'question', { quotes: [quote(1)], attachments: withScreenshot ? ['sent-shot'] : [] })
    const wrapper = await mountArea(state.coordinator)
    await wrapper.get('[data-testid="message-edit"]').trigger('click')
    return { ...state, controller, wrapper, editor: () => wrapper.get('[data-testid="message-editor"]') }
  }

  it('keeps the editor and its quotes when a shorter replacement file no longer has the original page', async () => {
    const { coordinator, db, session } = await setup()
    const controller = coordinator.getSnapshot().controller
    await controller.send('第五页的问题', 'question', { page: 5, quotes: [quote(1)] })
    await db.pages(session.id, 3)
    await controller.restore()
    controller.store.editQuestion = vi.fn()
    const wrapper = await mountArea(coordinator)
    await wrapper.get('[data-testid="message-edit"]').trigger('click')
    const editor = () => wrapper.get('[data-testid="message-editor"]')
    await editor().get('textarea').setValue('保留我的修改')
    await editor().get('[data-testid="message-edit-send"]').trigger('click')
    await flushPromises()
    expect(controller.store.editQuestion).not.toHaveBeenCalled()
    expect(controller.getSnapshot().error).toContain('页面已不存在')
    expect(editor().get('textarea').element.value).toBe('保留我的修改')
    expect(editor().get('[data-testid="quote-chip"]').text()).toContain(quote(1).text)
    expect(editor().get('[data-testid="message-edit-cancel"]').attributes('disabled')).toBeUndefined()
  })

  it('keeps an uploading edit attached to its chat while allowing another chat to compose', async () => {
    vi.spyOn(attachments, 'apiUploadAttachment').mockResolvedValue({ id: 'editing-shot' })
    const deleted = vi.spyOn(attachments, 'apiDeleteAttachment').mockResolvedValue(undefined)
    const { controller, wrapper, editor } = await editingArea(true)
    await editor().get('[data-testid="composer-capture"]').trigger('click')
    wrapper.getComponent(RegionScreenshotOverlay).vm.$emit('confirm', { x: 0, y: 0, width: 20, height: 20 })
    await flushPromises()
    const { conversationId, messages: [user, answer] } = controller.getSnapshot()
    let finishSave
    controller.store.editQuestion = vi.fn((_chat, _id, text, selection) => new Promise(resolve => {
      finishSave = () => resolve({
        changed: true, requestId: 'edit', branchPath: ['edit'],
        user: { ...user, ...selection, id: 'edited-user', requestId: 'edit', sequence: 2, content: text },
        answer: { ...answer, id: 'edited-answer', requestId: 'edit', sequence: 3, content: '', status: 'pending' },
      })
    }))
    await editor().get('textarea').setValue('带有新截图的编辑')
    await editor().get('[data-testid="message-edit-send"]').trigger('click')
    const creating = controller.createConversation()
    await flushPromises()
    expect(wrapper.find('[data-testid="message-editor"]').exists()).toBe(false)
    expect(wrapper.get('textarea').attributes('disabled')).toBeUndefined()
    expect(deleted).not.toHaveBeenCalled()
    controller.selectConversation(conversationId)
    await nextTick()
    expect(editor().get('[data-testid="message-edit-send"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="composer-send"]').attributes('aria-label')).toBe('停止回答')
    finishSave()
    await creating
    await flushPromises()
    expect(wrapper.find('[data-testid="message-editor"]').exists()).toBe(false)
    expect(wrapper.get('.user-text').text()).toBe('带有新截图的编辑')
    expect(wrapper.get('[data-status="completed"].assistant').text()).toContain('回答')
    expect(controller.getSnapshot().messages.at(-2).attachments).toEqual(['sent-shot', 'editing-shot'])
    expect(deleted).not.toHaveBeenCalled()
  })

  it('restores a rejected background edit without replacing the other chat’s input', async () => {
    const { controller, wrapper, editor } = await editingArea()
    let rejectSave
    controller.store.editQuestion = vi.fn(() => new Promise((_resolve, reject) => { rejectSave = reject }))
    const { conversationId } = controller.getSnapshot()
    await editor().get('textarea').setValue('保存失败的草稿')
    await editor().get('[data-testid="message-edit-send"]').trigger('click')
    const creating = controller.createConversation()
    await flushPromises()
    await wrapper.get('textarea').setValue('另一个对话的输入')
    rejectSave(new Error('写入失败'))
    await creating
    await flushPromises()
    expect(wrapper.get('textarea').element.value).toBe('另一个对话的输入')
    controller.selectConversation(conversationId)
    await nextTick()
    expect(editor().get('textarea').element.value).toBe('保存失败的草稿')
    expect(editor().get('[data-testid="message-edit-send"]').attributes('disabled')).toBeUndefined()
  })

  it('disables submission without showing a stop button during a branch selection, preserving the composer text', async () => {
    const { coordinator } = await setup()
    const controller = coordinator.getSnapshot().controller
    await controller.send('原问题')
    const wrapper = await mountArea(coordinator)
    await wrapper.get('textarea').setValue('正在输入的新问题')
    const [user] = controller.getSnapshot().messages
    let finish
    controller.store.selectBranch = vi.fn(() => new Promise(resolve => { finish = resolve }))
    const selection = controller.selectBranch(user.id, user.requestId)
    await flushPromises()
    const send = () => wrapper.get('[data-testid="composer-send"]')
    expect(send().attributes('aria-label')).toBe('发送问题')
    expect(send().attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="message-edit"]').attributes('disabled')).toBeDefined()
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
    finish({ branchPath: [user.requestId] })
    await selection
    await nextTick()
    expect(wrapper.get('textarea').element.value).toBe('正在输入的新问题')
    expect(send().attributes('disabled')).toBeUndefined()
    expect(controller.getSnapshot().messages).toHaveLength(2)
  })

  it('routes new quotes into the edit, keeps fixed page references outside, and cancels without touching old or pending input', async () => {
    const { coordinator, wrapper, editor } = await editingArea()
    expect(editor().get('[data-testid="quote-chip"]').text()).toContain(quote(1).text)
    expect(wrapper.get('[data-testid="focus-page-chip"]').find('.quote-chip-remove').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-page"]').text()).toBe('第 1 页')
    await addQuote(quote(2))
    expect(editor().findAll('[data-testid="quote-chip"]')).toHaveLength(2)
    expect(pendingChips(wrapper)).toHaveLength(0)
    await editor().findAll('.quote-chip-remove')[0].trigger('click')
    await editor().get('textarea').setValue('临时修改')
    await editor().get('[data-testid="message-edit-cancel"]').trigger('click')
    expect(messagesOf(coordinator).find(item => item.role === 'user')).toMatchObject({ content: '原问题', quotes: [quote(1)] })
    expect(wrapper.find('[data-testid="message-editor"]').exists()).toBe(false)
    expect(pendingChips(wrapper)).toHaveLength(0)
  })

  it('uses quote limits in the editor and keeps the draft when saving fails', async () => {
    const { controller, wrapper, editor } = await editingArea()
    mocks.settings.value = { chat: { maxQuotes: 2 } }
    await addQuote(quote(2)); await addQuote(quote(3))
    expect(editor().findAll('.quote-chip-text').map(item => item.text())).toEqual([quote(2).text, quote(3).text])
    const send = vi.spyOn(controller, 'editQuestion').mockResolvedValueOnce(false)
    await editor().get('[data-testid="message-edit-send"]').trigger('click')
    await flushPromises()
    expect(send).toHaveBeenCalledWith(expect.any(String), '原问题', expect.objectContaining({ quotes: [quote(2), quote(3)], attachments: [] }))
    expect(wrapper.find('[data-testid="message-editor"]').exists()).toBe(true)
    send.mockImplementationOnce(async (_id, _text, options) => { options.onAccepted(); return true })
    await editor().get('[data-testid="message-edit-send"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="message-editor"]').exists()).toBe(false)
  })

  it('detaches sent screenshots without deleting their files, and deletes only unsent captures on cancel', async () => {
    const uploaded = vi.spyOn(attachments, 'apiUploadAttachment').mockResolvedValue({ id: 'new-shot' })
    const deleted = vi.spyOn(attachments, 'apiDeleteAttachment').mockResolvedValue(undefined)
    const { wrapper, editor, controller } = await editingArea(true)
    await editor().get('.shot-remove').trigger('click')
    expect(deleted).not.toHaveBeenCalled()
    await editor().get('[data-testid="composer-capture"]').trigger('click')
    wrapper.findComponent(RegionScreenshotOverlay).vm.$emit('confirm', { x: 0, y: 0, width: 20, height: 20 })
    await flushPromises()
    expect(uploaded).toHaveBeenCalledTimes(1)
    expect(editor().get('[data-testid="screenshot-chip"] img').attributes('src')).toContain('new-shot')
    await editor().get('[data-testid="message-edit-cancel"]').trigger('click')
    expect(deleted).toHaveBeenCalledWith(expect.any(String), 'new-shot')
    expect(deleted).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().messages.find(item => item.role === 'user').attachments).toEqual(['sent-shot'])
  })

  it('discards a late capture after cancelling or switching conversations instead of attaching it to another draft', async () => {
    let finishUpload
    vi.spyOn(attachments, 'apiUploadAttachment').mockImplementation(() => new Promise(resolve => { finishUpload = resolve }))
    const deleted = vi.spyOn(attachments, 'apiDeleteAttachment').mockResolvedValue(undefined)
    const { controller, wrapper, editor } = await editingArea(true)
    await editor().get('[data-testid="composer-capture"]').trigger('click')
    wrapper.findComponent(RegionScreenshotOverlay).vm.$emit('confirm', { x: 0, y: 0, width: 20, height: 20 })
    await flushPromises()
    await editor().get('[data-testid="message-edit-cancel"]').trigger('click')
    await controller.createConversation()
    finishUpload({ id: 'late-shot' })
    await flushPromises()
    expect(deleted).toHaveBeenCalledWith(expect.any(String), 'late-shot')
    expect(wrapper.find('[data-testid="screenshot-chip"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-editor"]').exists()).toBe(false)
  })
})
