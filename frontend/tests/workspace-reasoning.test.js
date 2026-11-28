import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ChatMessage from '@/components/Workspace/ChatMessage.vue'
import PageExplanation from '@/components/Workspace/PageExplanation.vue'
import { locale } from '@/i18n/Index.js'

beforeEach(() => { locale.value = 'zh-CN' })
afterEach(() => { document.body.innerHTML = '' })

function mountMessage(props = {}) {
  return mount(ChatMessage, {
    props: {
      role: 'assistant',
      content: '答案正文',
      reasoning: '',
      status: 'completed',
      ...props,
    },
    attachTo: document.body,
  })
}

describe('chat reasoning row', () => {
  it('renders nothing without reasoning', () => {
    const wrapper = mountMessage()
    expect(wrapper.find('[data-testid="message-reasoning"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-content"]').exists()).toBe(true)
  })

  it('stays collapsed as 「思考过程」 and expands to the raw reasoning text', async () => {
    const wrapper = mountMessage({ reasoning: '先看公式 $x^2$，再解释变量。' })
    const toggle = wrapper.find('[data-testid="message-reasoning-toggle"]')
    expect(toggle.text()).toBe('思考过程')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.attributes('aria-label')).toBe('展开思考过程')
    expect(wrapper.find('[data-testid="message-reasoning"] .n-spin-body').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-reasoning-content"]').exists()).toBe(false)

    await toggle.trigger('click')
    const body = wrapper.find('[data-testid="message-reasoning-content"]')
    expect(body.find('pre.thinking-content').text()).toBe('先看公式 $x^2$，再解释变量。')
    expect(body.find('.katex').exists()).toBe(false)
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.attributes('aria-label')).toBe('收起思考过程')
    expect(wrapper.findAll('[data-testid="message-content"]')).toHaveLength(1)
  })

  it('shows a spinner and 「思考中 · 已推理 N 字」 while only reasoning has streamed', () => {
    const wrapper = mountMessage({ content: '', status: 'streaming', reasoning: '正在分析' })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('思考中 · 已推理 4 字')
    expect(wrapper.find('[data-testid="message-reasoning"] .n-spin-body').exists()).toBe(true)
    expect(wrapper.find('[data-testid="generation-feedback"]').exists()).toBe(false)
  })

  it('switches to 「思考过程」 without a spinner once answer text arrives', () => {
    const wrapper = mountMessage({ status: 'streaming', reasoning: '推理内容', content: '开始回答' })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('思考过程')
    expect(wrapper.find('[data-testid="message-reasoning"] .n-spin-body').exists()).toBe(false)
  })
})

describe('page explanation', () => {
  const message = {
    id: 'a1', documentId: 'doc', sequence: 1, role: 'assistant', pageNumber: 2,
    kind: 'explain', content: '讲解正文', status: 'completed', requestId: 'r1',
    reasoning: '思考一下这一页',
  }

  it('never shows the model reasoning', () => {
    const wrapper = mount(PageExplanation, {
      props: { page: 2, presentation: { formal: message, draft: null, busy: false } },
      attachTo: document.body,
    })
    expect(wrapper.find('[data-testid="message-reasoning"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('思考一下这一页')
    expect(wrapper.find('[data-testid="message-content"]').text()).toContain('讲解正文')
  })

  it('keeps the first-token spinner while a draft has only reasoning', () => {
    const draft = { ...message, id: 'a2', content: '', status: 'streaming', reasoning: '仍在思考' }
    const wrapper = mount(PageExplanation, {
      props: { page: 2, presentation: { formal: null, draft, busy: true } },
      attachTo: document.body,
    })
    expect(wrapper.find('[data-testid="explanation-spinner"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-reasoning"]').exists()).toBe(false)
  })
})
