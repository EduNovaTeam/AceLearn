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

describe('chat reasoning section', () => {
  it('renders nothing without reasoning', () => {
    const wrapper = mountMessage()
    expect(wrapper.find('[data-testid="message-reasoning"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-content"]').exists()).toBe(true)
  })

  it('keeps the reasoning collapsed by default and expands it on the header', async () => {
    const wrapper = mountMessage({ reasoning: '先看公式，再解释变量。' })
    const section = wrapper.find('[data-testid="message-reasoning"]')
    expect(section.exists()).toBe(true)

    const toggle = wrapper.find('[data-testid="message-reasoning-toggle"]')
    expect(toggle.text()).toBe('思考过程')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[data-testid="message-reasoning-content"]').exists()).toBe(false)

    await toggle.trigger('click')
    const body = wrapper.find('[data-testid="message-reasoning-content"]')
    expect(body.exists()).toBe(true)
    expect(body.text()).toContain('先看公式')
    expect(toggle.attributes('aria-expanded')).toBe('true')

    // `message-content` stays unique to the answer text.
    expect(body.find('[data-testid="message-content"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="message-content"]')).toHaveLength(1)
  })

  it('says 思考中… while only reasoning has streamed', () => {
    const wrapper = mountMessage({ content: '', status: 'streaming', reasoning: '正在分析' })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('思考中…')
    expect(wrapper.find('[data-testid="message-reasoning"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="generation-feedback"]').exists()).toBe(false)
  })

  it('switches to 思考过程 once answer text arrives', () => {
    const wrapper = mountMessage({ status: 'streaming', reasoning: '推理内容', content: '开始回答' })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('思考过程')
  })
})

describe('explanation reasoning section', () => {
  const message = {
    id: 'a1', documentId: 'doc', sequence: 1, role: 'assistant', pageNumber: 2,
    kind: 'explain', content: '讲解正文', status: 'completed', requestId: 'r1',
    reasoning: '思考一下这一页',
  }

  it('shows a collapsed 思考过程 above the explanation', async () => {
    const wrapper = mount(PageExplanation, {
      props: { page: 2, presentation: { formal: message, draft: null, busy: false } },
      attachTo: document.body,
    })
    const toggle = wrapper.find('[data-testid="message-reasoning-toggle"]')
    expect(toggle.exists()).toBe(true)
    expect(toggle.text()).toBe('思考过程')
    expect(wrapper.find('[data-testid="message-reasoning-content"]').exists()).toBe(false)

    await toggle.trigger('click')
    const body = wrapper.find('[data-testid="message-reasoning-content"]')
    expect(body.text()).toContain('思考一下这一页')
    expect(body.find('[data-testid="message-content"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="message-content"]')).toHaveLength(1)
  })

  it('renders a reasoning-only streaming draft instead of the first-token spinner', () => {
    const draft = { ...message, id: 'a2', content: '', status: 'streaming', reasoning: '仍在思考' }
    const wrapper = mount(PageExplanation, {
      props: { page: 2, presentation: { formal: null, draft, busy: true } },
      attachTo: document.body,
    })
    expect(wrapper.find('[data-testid="explanation-spinner"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('思考中…')
  })
})
