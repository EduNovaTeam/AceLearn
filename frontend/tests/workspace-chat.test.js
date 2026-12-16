import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { h } from 'vue'
import { locale } from '@/i18n/Index.js'
import ChatComposer from '@/components/Workspace/ChatComposer.vue'
import ChatMessage from '@/components/Workspace/ChatMessage.vue'
import LearningChat from '@/components/Workspace/LearningChat.vue'
import QuoteChip from '@/components/Workspace/QuoteChip.vue'
import QuestionEditor from '@/components/Workspace/QuestionEditor.vue'
import ContextBudgetIndicator from '@/components/Workspace/ContextBudgetIndicator.vue'

beforeEach(() => { locale.value = 'zh-CN' })

const mounted = []
function mountView(component, props = {}) {
  const wrapper = mount(component, { props, attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

const keydown = (element, init) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  // jsdom 的 KeyboardEvent 构造器不接受这两个只读字段时手动补上。
  if (init.isComposing !== undefined && event.isComposing !== init.isComposing) {
    Object.defineProperty(event, 'isComposing', { value: init.isComposing })
  }
  if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  element.dispatchEvent(event)
  return event
}

describe('ChatComposer', () => {
  const textarea = (wrapper) => wrapper.find('textarea')
  const send = (wrapper) => wrapper.find('[data-testid="composer-send"]')

  it('sends trimmed text on Enter and clears the draft', async () => {
    const wrapper = mountView(ChatComposer)
    expect(textarea(wrapper).attributes('aria-label')).toBe('你的问题')
    expect(send(wrapper).attributes('disabled')).toBeDefined()

    await textarea(wrapper).setValue('  这一页讲什么？  ')
    expect(send(wrapper).attributes('disabled')).toBeUndefined()
    await textarea(wrapper).trigger('keydown', { key: 'Enter' })

    expect(wrapper.emitted('submit')).toEqual([['这一页讲什么？']])
    expect(textarea(wrapper).element.value).toBe('')
  })

  it('does not send on Shift+Enter (newline) or an empty draft', async () => {
    const wrapper = mountView(ChatComposer)
    await textarea(wrapper).setValue('第一行')
    await textarea(wrapper).trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(wrapper.emitted('submit')).toBeUndefined()

    await textarea(wrapper).setValue('   ')
    await textarea(wrapper).trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  it('never sends while an IME candidate is being confirmed', async () => {
    const wrapper = mountView(ChatComposer)
    await textarea(wrapper).setValue('中文输入')

    keydown(textarea(wrapper).element, { key: 'Enter', isComposing: true })
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('submit')).toBeUndefined()

    keydown(textarea(wrapper).element, { key: 'Enter', keyCode: 229 })
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(textarea(wrapper).element.value).toBe('中文输入')
  })

  it('shows the stop button while streaming and emits stop instead of submit', async () => {
    const wrapper = mountView(ChatComposer, { streaming: true })
    expect(send(wrapper).attributes('aria-label')).toBe('停止回答')

    await send(wrapper).trigger('click')
    expect(wrapper.emitted('stop')).toHaveLength(1)
    expect(wrapper.emitted('submit')).toBeUndefined()

    await textarea(wrapper).setValue('生成中不会再发')
    await textarea(wrapper).trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  it('has no attachment control', () => {
    const wrapper = mountView(ChatComposer)
    expect(wrapper.findAll('button')).toHaveLength(1)
    expect(wrapper.find('input[type="file"]').exists()).toBe(false)
  })

  it('puts the leading slot (the screenshot button) left of the textarea', () => {
    const wrapper = mount(ChatComposer, { slots: { leading: () => h('button', { class: 'lead' }, '截图') }, attachTo: document.body })
    mounted.push(wrapper)
    const composer = wrapper.find('.composer')
    expect(composer.classes()).toContain('has-leading')
    expect(composer.element.firstElementChild.classList.contains('leading')).toBe(true)
    expect(composer.element.firstElementChild.nextElementSibling.classList.contains('ta-wrap')).toBe(true)
  })
})

describe('ChatMessage', () => {
  const quote = (id, page = 3) => ({
    id, text: `引用 ${id} 的原文`, kind: 'page', page, start: 0, length: 4,
  })

  it('shows user quotes above the bubble and the page below it', async () => {
    const wrapper = mountView(ChatMessage, {
      role: 'user',
      content: '这部分怎么理解？',
      pageNumber: 3,
      status: 'completed',
      quotes: [quote('q1'), quote('q2')],
    })
    const column = wrapper.find('.user-col')
    expect(column.findAllComponents(QuoteChip)).toHaveLength(2)
    // 引用在气泡上方，页码在气泡下方
    expect(column.element.firstElementChild.classList.contains('attachment-row')).toBe(true)
    expect(column.find('.user-actions [data-testid="message-page"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-page"]').text()).toBe('第 3 页')

    await wrapper.find('[data-testid="message-page"]').trigger('click')
    expect(wrapper.emitted('reveal-page')).toEqual([[3]])

    await wrapper.findAll('.quote-chip-open')[1].trigger('click')
    expect(wrapper.emitted('reveal-quote')).toEqual([[quote('q2')]])
  })

  it('shows sent screenshots after the quotes above the bubble', () => {
    const wrapper = mountView(ChatMessage, {
      role: 'user', content: '截图里是什么？', pageNumber: 2, status: 'completed',
      quotes: [quote('q1')], screenshots: ['/shots/a', '/shots/b'],
    })
    const row = wrapper.find('.attachment-row')
    expect(row.findAllComponents(QuoteChip)).toHaveLength(1)
    const shots = row.findAll('[data-testid="message-screenshot"]')
    expect(shots.map(shot => shot.find('img').attributes('src'))).toEqual(['/shots/a', '/shots/b'])
    expect(shots[1].find('img').attributes('alt')).toBe('截图 2')
    expect(row.element.lastElementChild).toBe(shots[1].element)
    expect(shots[0].find('.shot-remove').exists()).toBe(false)
  })

  it('waits for the first assistant token with generation feedback and a skeleton', () => {
    const wrapper = mountView(ChatMessage, {
      role: 'assistant', content: '', pageNumber: 2, status: 'pending',
    })
    expect(wrapper.attributes('data-status')).toBe('pending')
    expect(wrapper.attributes('data-page')).toBe('2')
    expect(wrapper.find('[data-testid="generation-feedback"]').exists()).toBe(true)
    expect(wrapper.find('.n-skeleton').exists()).toBe(true)
    expect(wrapper.find('.attachment-row').exists()).toBe(false)
  })

  it('renders the assistant answer without generation feedback once content arrives', async () => {
    const wrapper = mountView(ChatMessage, {
      role: 'assistant', content: '这是回答', pageNumber: 2, status: 'streaming',
    })
    expect(wrapper.find('[data-testid="generation-feedback"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('这是回答')

    await wrapper.setProps({ status: 'completed' })
    expect(wrapper.find('[data-testid="generation-feedback"]').exists()).toBe(false)
  })

  it.each([['\\', 'completed'], ['~', 'completed'], ['\\', 'stopped'], ['~', 'error']])(
    'shows the short answer %s and its actions only once its status is %s', async (content, status) => {
      const wrapper = mountView(ChatMessage, {
        role: 'assistant', content, status: 'streaming', pageNumber: 1, messageId: 'answer',
        showBudget: true, budget: { usedTokens: 25, contextWindow: 100, estimated: false },
      })
      expect(wrapper.find('[data-testid="message-content"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="message-copy"]').exists()).toBe(false)
      await wrapper.setProps({ status })
      expect(wrapper.get('[data-testid="message-content"]').text()).toBe(content)
      expect(wrapper.get('[data-testid="message-copy"]').attributes('aria-label')).toBe('复制')
      expect(wrapper.get('[data-testid="context-budget"]').attributes('aria-label')).toContain('25.0%')
      expect(wrapper.find('[data-quote-root]').exists()).toBe(status === 'completed')
      expect(wrapper.find('.msg-empty').exists()).toBe(false)
    },
  )

  it('explains a stopped or failed answer instead of leaving the block empty', async () => {
    const stopped = mountView(ChatMessage, {
      role: 'assistant', content: '', pageNumber: 2, status: 'stopped',
    })
    expect(stopped.text()).toContain('尚未产生回答')
    expect(stopped.text()).toContain('已停止')

    const failed = mountView(ChatMessage, {
      role: 'assistant', content: '', pageNumber: 2, status: 'error', error: '回答失败，请重试',
    })
    expect(failed.text()).toContain('未能生成回答')
    expect(failed.text()).toContain('回答失败，请重试')
  })

  it('copies only the raw input or output text and reports clipboard failure', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    for (const role of ['user', 'assistant']) {
      const wrapper = mountView(ChatMessage, { role, content: '**原始文字** $x^2$', status: 'completed', pageNumber: 2 })
      await wrapper.get('[data-testid="message-copy"]').trigger('click')
      expect(writeText).toHaveBeenLastCalledWith('**原始文字** $x^2$')
      expect(wrapper.get('[data-testid="message-copy"]').attributes('aria-label')).toBe('已复制')
    }
    writeText.mockRejectedValueOnce(new Error('denied'))
    const failed = mountView(ChatMessage, { role: 'user', content: '失败', status: 'completed' })
    await failed.get('[data-testid="message-copy"]').trigger('click')
    expect(failed.get('[data-testid="message-copy"]').attributes('aria-label')).toBe('复制失败')
  })

  it('places copy before edit and keeps the page link outside the full-width editor', async () => {
    const wrapper = mountView(ChatMessage, { role: 'user', content: '原来的问题', status: 'completed', editable: true, pageNumber: 2 })
    expect(wrapper.findAll('.user-actions button').map(button => button.attributes('data-testid')))
      .toEqual(['message-copy', 'message-edit', 'message-page'])
    await wrapper.get('[data-testid="message-edit"]').trigger('click')
    expect(wrapper.emitted('edit')).toHaveLength(1)
    await wrapper.setProps({ editing: true })
    expect(wrapper.find('[data-testid="message-copy"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-page"]').text()).toBe('第 2 页')
    await wrapper.get('[data-testid="message-page"]').trigger('click')
    expect(wrapper.emitted('reveal-page')).toEqual([[2]])
  })

  it('shows branch arrows below the page and emits the selected request ID', async () => {
    const wrapper = mountView(ChatMessage, { role: 'user', content: '问题二', status: 'completed', pageNumber: 3,
      branch: { index: 1, requestIds: ['first', 'second'] } })
    expect(wrapper.get('[data-testid="message-branches"]').text()).toBe('<2/2>')
    await wrapper.get('button[aria-label="上一个分支"]').trigger('click')
    expect(wrapper.emitted('branch')).toEqual([['first']])
    expect(wrapper.get('button[aria-label="下一个分支"]').attributes('disabled')).toBeDefined()
  })

  it('renders the used-context ring with the last answer only and labels estimates', async () => {
    const wrapper = mountView(LearningChat, { messages: [
      { id: 'a1', role: 'assistant', content: '旧回答', status: 'completed', budget: { usedTokens: 5, contextWindow: 100, estimated: true } },
      { id: 'a2', role: 'assistant', content: '新回答', status: 'completed', budget: { usedTokens: 25, contextWindow: 100, estimated: false } },
    ] })
    expect(wrapper.findAll('[data-testid="context-budget"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="context-budget"]').attributes('aria-label')).toContain('25 | 100 | 25.0%')
    expect(wrapper.get('.budget-used').attributes('stroke-dasharray')).toBe('25 100')
  })
})

describe('QuestionEditor', () => {
  const draft = () => ({ text: '原问题', quotes: [{ id: 'q', kind: 'page', page: 2, text: '原引用' }], screenshots: [{ id: 's', url: '/shot' }] })
  it('includes sent quotes and screenshots, and removes them without changing the original arrays', async () => {
    const original = draft()
    const wrapper = mountView(QuestionEditor, { draft: original })
    expect(wrapper.get('[data-testid="quote-chip"]').text()).toContain('原引用')
    expect(wrapper.get('[data-testid="screenshot-chip"] img').attributes('src')).toBe('/shot')
    await wrapper.get('.quote-chip-remove').trigger('click')
    await wrapper.get('.shot-remove').trigger('click')
    expect(wrapper.emitted('remove-quote')).toEqual([[original.quotes[0]]])
    expect(wrapper.emitted('remove-screenshot')).toEqual([[original.screenshots[0]]])
    expect(original.quotes).toHaveLength(1)
    expect(original.screenshots).toHaveLength(1)
  })
  it('keeps the sent-message order for multiple quotes and screenshots while editing', () => {
    const original = draft()
    original.quotes.push({ ...original.quotes[0], id: 'q2', text: '第二条引用' })
    original.screenshots.push({ id: 's2', url: '/second-shot' })
    const sent = mountView(ChatMessage, { role: 'user', status: 'completed', content: original.text,
      quotes: original.quotes, screenshots: original.screenshots.map(item => item.url) })
    const editor = mountView(QuestionEditor, { draft: original })
    const order = wrapper => wrapper.findAll('.quote-chip, .shot').map(item => item.find('img').exists()
      ? item.get('img').attributes('src') : item.get('.quote-chip-text').text())
    expect(order(editor)).toEqual(order(sent))
    expect(order(editor)).toEqual(['原引用', '第二条引用', '/shot', '/second-shot'])
  })
  it('sends attachment-only changes but rejects unchanged, empty and capturing drafts', async () => {
    const wrapper = mountView(QuestionEditor, { draft: draft() })
    const send = () => wrapper.get('[data-testid="message-edit-send"]')
    expect(send().attributes('disabled')).toBeDefined()
    await wrapper.setProps({ changed: true })
    await send().trigger('click')
    expect(wrapper.emitted('submit')).toEqual([['原问题']])
    await wrapper.setProps({ capturing: true })
    expect(send().attributes('disabled')).toBeDefined()
    await wrapper.setProps({ capturing: false, draft: { ...draft(), text: '   ' } })
    expect(send().attributes('disabled')).toBeDefined()
    await wrapper.setProps({ draft: { ...draft(), text: 'x'.repeat(4001) } })
    expect(send().attributes('disabled')).toBeDefined()
  })
  it('keeps IME and Shift+Enter local; Escape cancels and plain Enter submits', async () => {
    const wrapper = mountView(QuestionEditor, { draft: draft(), changed: true })
    const input = wrapper.get('textarea')
    keydown(input.element, { key: 'Enter', isComposing: true })
    keydown(input.element, { key: 'Enter', keyCode: 229 })
    await input.trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(wrapper.emitted('submit')).toBeUndefined()
    await input.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit')).toEqual([['原问题']])
  })
})

describe('ContextBudgetIndicator', () => {
  it.each([[0, '0 100'], [25, '25 100'], [100, '100 100'], [125, '100 100']])('draws used occupancy at %s percent without wrapping past a full ring', (usedTokens, dash) => {
    const wrapper = mountView(ContextBudgetIndicator, { budget: { usedTokens, contextWindow: 100, estimated: false } })
    expect(wrapper.get('.budget-used').attributes('stroke-dasharray')).toBe(dash)
    expect(wrapper.get('[data-testid="context-budget"]').attributes('aria-label')).toContain(`${usedTokens.toFixed(1)}%`)
  })
})

describe('QuoteChip', () => {
  const quote = {
    id: 'q1',
    text: '这是一段超过二十个字符的引用文字，用来确认标签会截断显示并且在末尾追加省略号',
    kind: 'explanation',
    page: 4,
    messageId: 'm1',
    start: 2,
    length: 10,
  }

  it('truncates the label to twenty characters and keeps the full text in the tooltip', () => {
    const wrapper = mountView(QuoteChip, { quote })
    expect(wrapper.find('.quote-chip-text').text()).toBe('这是一段超过二十个字符的引用文字，用来确…')
    expect(wrapper.find('.quote-chip-open').attributes('data-tooltip')).toBe(quote.text)
    expect(wrapper.attributes('data-kind')).toBe('explanation')
    expect(wrapper.attributes('data-page')).toBe('4')
  })

  it('collapses whitespace in the label and emits open with the quote', async () => {
    const wrapper = mountView(QuoteChip, {
      quote: { ...quote, text: '  第一行\n 第二行  ' },
    })
    expect(wrapper.find('.quote-chip-text').text()).toBe('第一行 第二行')

    await wrapper.find('.quote-chip-open').trigger('click')
    expect(wrapper.emitted('open')).toEqual([[{ ...quote, text: '  第一行\n 第二行  ' }]])
  })

  it('only shows the remove button for pending chips', async () => {
    const plain = mountView(QuoteChip, { quote })
    expect(plain.find('.quote-chip-remove').exists()).toBe(false)

    const removable = mountView(QuoteChip, { quote, removable: true })
    await removable.find('.quote-chip-remove').trigger('click')
    expect(removable.emitted('remove')).toEqual([[quote]])
  })
})

describe('LearningChat', () => {
  const quote = { id: 'q1', text: '选中的原文', kind: 'page', page: 2, start: 0, length: 4 }
  const messages = [
    { id: 'q', role: 'user', kind: 'question', content: '问题一', pageNumber: 2, status: 'completed' },
    { id: 'e', role: 'assistant', kind: 'explain', content: '讲解正文', pageNumber: 2, status: 'completed' },
    { id: 'a', role: 'assistant', kind: 'question', content: '回答一', pageNumber: 2, status: 'completed' },
  ]

  it('shows the question thread without page explanations', () => {
    const wrapper = mountView(LearningChat, { messages })
    expect(wrapper.findAll('[data-testid="message"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('问题一')
    expect(wrapper.text()).toContain('回答一')
    expect(wrapper.text()).not.toContain('讲解正文')
  })

  it('pins the retried local-only question, then the first answer text once even when both ids are reused', async () => {
    const user = { ...messages[0], requestId: 'retry' }
    const answer = { ...messages[2], requestId: 'retry', content: '' }
    const wrapper = mountView(LearningChat, { messages: [
      { ...user, localOnly: true }, { ...answer, status: 'error', localOnly: true },
    ] })
    await flushPromises()
    const viewport = wrapper.get('[data-testid="chat-viewport"]').element
    viewport.style.paddingTop = '0px'
    viewport.getBoundingClientRect = () => ({ top: 30 })
    const position = (id, top) => {
      wrapper.get(`[data-message-id="${id}"]`).element.getBoundingClientRect = () => ({ top: 30 + top - viewport.scrollTop })
    }
    position(user.id, 80)
    position(answer.id, 160)
    const update = async (status, content) => {
      await wrapper.setProps({ messages: [user, { ...answer, status, content }] })
      await flushPromises()
    }
    await update('pending', '')
    expect(viewport.scrollTop).toBe(80)
    await update('streaming', '开始回答')
    expect(viewport.scrollTop).toBe(160)
    viewport.scrollTop = 40
    await update('streaming', '开始回答，补上下一段')
    await update('completed', '开始回答，补上下一段。')
    expect(viewport.scrollTop).toBe(40)
  })

  it('shows pending quotes above the composer and removes them on request', async () => {
    const wrapper = mountView(LearningChat, { messages: [], quotes: [quote] })
    const pending = wrapper.find('[data-testid="pending-quotes"]')
    expect(pending.exists()).toBe(true)
    expect(pending.findAllComponents(QuoteChip)).toHaveLength(1)

    await pending.find('.quote-chip-remove').trigger('click')
    expect(wrapper.emitted('remove-quote')).toEqual([[quote]])
  })

  it('always leads the quotes with the focused page, which cannot be removed and reveals the page', async () => {
    const wrapper = mountView(LearningChat, { messages: [], quotes: [quote], focusedPage: 3 })
    const chips = wrapper.find('[data-testid="pending-quotes"]').findAll('.quote-chip')
    expect(chips).toHaveLength(2)
    expect(chips[0].attributes('data-testid')).toBe('focus-page-chip')
    expect(chips[0].text()).toBe('第 3 页')
    expect(chips[0].find('.quote-chip-remove').exists()).toBe(false)

    await chips[0].find('.quote-chip-open').trigger('click')
    expect(wrapper.emitted('reveal-page')).toEqual([[3]])

    await wrapper.setProps({ focusedPage: 4, quotes: [] })
    expect(wrapper.find('[data-testid="focus-page-chip"]').text()).toBe('第 4 页')
  })

  it('shows the unconfirmed selection as an inert dashed pre-quote after the real quotes', async () => {
    const draft = { id: 'd1', text: '还没点引用的选区文字', kind: 'page', page: 3, start: 0, length: 10 }
    const wrapper = mountView(LearningChat, { messages: [], quotes: [quote], focusedPage: 3, draftQuote: draft })
    const chips = wrapper.find('[data-testid="pending-quotes"]').findAll('.quote-chip')
    expect(chips.map(chip => chip.attributes('data-testid'))).toEqual(['focus-page-chip', 'quote-chip', 'draft-quote-chip'])
    expect(chips[2].classes()).toContain('draft')
    expect(chips[2].text()).toBe('还没点引用的选区文字')
    expect(chips[2].find('button').exists()).toBe(false)

    await wrapper.setProps({ draftQuote: null })
    expect(wrapper.find('[data-testid="draft-quote-chip"]').exists()).toBe(false)
  })

  it('sends and stops through the composer and reveals pages from the thread', async () => {
    const wrapper = mountView(LearningChat, { messages })
    await wrapper.find('textarea').setValue('  追问  ')
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['追问']])

    await wrapper.findAll('[data-testid="message-page"]')[0].trigger('click')
    expect(wrapper.emitted('reveal-page')).toEqual([[2]])
  })

  it('stops the running answer from the composer button', async () => {
    const wrapper = mountView(LearningChat, { messages, streaming: true })
    await wrapper.find('[data-testid="composer-send"]').trigger('click')
    expect(wrapper.emitted('stop')).toHaveLength(1)
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('shows the empty-state hint when there is no question yet', () => {
    const wrapper = mountView(LearningChat, { messages: [] })
    expect(wrapper.text()).toContain('有什么想问的？')
    expect(wrapper.findAll('[data-testid="message"]')).toHaveLength(0)
  })

  it('offers the screenshot button on the composer only when enabled, and only while it may be used', async () => {
    const plain = mountView(LearningChat, { messages: [] })
    expect(plain.find('[data-testid="composer-capture"]').exists()).toBe(false)

    const wrapper = mountView(LearningChat, { messages: [], screenshotsEnabled: true })
    const button = () => wrapper.find('[data-testid="composer-capture"]')
    expect(button().attributes('aria-label')).toBe('截图')
    expect(button().attributes('disabled')).toBeUndefined()
    await button().trigger('click')
    expect(wrapper.emitted('capture')).toHaveLength(1)

    await wrapper.setProps({ captureBlocked: '提问模型未开启图片输入，无法附带截图' })
    expect(button().attributes('disabled')).toBeDefined()
    await wrapper.setProps({ captureBlocked: '', disabled: true })
    expect(button().attributes('disabled')).toBeDefined()
  })

  it('shows pending screenshots after the quotes, links sent ones to the session and removes pending ones on request', async () => {
    const shot = { id: 's1', url: '/api/learning/sessions/x/attachments/s1' }
    const sent = { id: 'u', role: 'user', kind: 'question', content: '看这里', pageNumber: 2, status: 'completed', attachments: ['a1'] }
    const wrapper = mountView(LearningChat, { messages: [sent], quotes: [quote], screenshots: [shot], sessionId: 'session-1', screenshotsEnabled: true })
    const pending = wrapper.find('[data-testid="pending-quotes"]')
    expect(pending.findAll('.quote-chip, .shot').map(chip => chip.attributes('data-testid'))).toEqual(['quote-chip', 'screenshot-chip'])
    expect(pending.find('[data-testid="screenshot-chip"] img').attributes('src')).toBe(shot.url)
    expect(wrapper.find('[data-testid="message-screenshot"] img').attributes('src')).toBe('/api/learning/sessions/session-1/attachments/a1')

    await pending.find('.shot-remove').trigger('click')
    expect(wrapper.emitted('remove-screenshot')).toEqual([[shot]])
  })
})
