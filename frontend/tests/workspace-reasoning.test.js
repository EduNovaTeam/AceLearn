import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { PAGE_LABEL } from '@/lib/learning/page-label.js'
import ChatMessage from '@/components/Workspace/ChatMessage.vue'
import PageExplanation from '@/components/Workspace/PageExplanation.vue'
import { locale } from '@/i18n/Index.js'

beforeEach(() => { locale.value = 'zh-CN' })
afterEach(() => { document.body.innerHTML = '' })
enableAutoUnmount(afterEach)

function mountMessage(props = {}) {
  return mount(ChatMessage, {
    props: {
      role: 'assistant',
      content: '答案正文',
      reasoning: '',
      status: 'completed',
      ...props,
    },
    global: { provide: { [PAGE_LABEL]: page => `第 ${page} 页` } },
    attachTo: document.body,
  })
}

const SEARCH = {
  id: 'c2', name: 'web_search', status: 'done', after: 5, query: '牛顿第二定律', provider: 'bocha',
  results: [{ title: '牛顿运动定律', url: 'https://example.com/newton', site: '示例百科' }, { title: '第二条', url: 'https://www.other.org/x' }],
}
const READ = { id: 'c1', name: 'read_pages', status: 'done', after: 5, pages: [{ page: 2, ok: true }, { page: 3, ok: true }] }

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

  it('shows the tool call instead of 「思考中」 while it runs and until the model thinks on', async () => {
    const wrapper = mountMessage({
      content: '', status: 'streaming', reasoning: '先读第二页',
      tools: [{ ...READ, status: 'running' }],
    })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('读取第 2 页、第 3 页')
    expect(wrapper.find('[data-testid="generation-feedback"]').exists()).toBe(false)
    await wrapper.setProps({ tools: [READ, { ...SEARCH, status: 'running', provider: undefined, results: undefined }] })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('联网搜索：牛顿第二定律')
    // Finished, with no new reasoning yet: the search and what it found stay in the label.
    await wrapper.setProps({ tools: [READ, SEARCH] })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('联网搜索：牛顿第二定律 · 博查 · 找到 2 条')
    await wrapper.setProps({ tools: [READ, { ...SEARCH, status: 'failed', provider: undefined, results: undefined, error: '超时' }] })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('联网搜索：牛顿第二定律 · 失败')
    // Once the model thinks on, the rotating thinking label comes back.
    await wrapper.setProps({ tools: [READ, SEARCH], reasoning: '先读第二页，再作答' })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('思考中 · 已推理 9 字')
  })

  it('shows a tool call row even before any reasoning text arrives', () => {
    const wrapper = mountMessage({ content: '', status: 'pending', tools: [{ ...SEARCH, status: 'running', results: undefined }] })
    expect(wrapper.find('[data-testid="message-reasoning-toggle"]').text()).toBe('联网搜索：牛顿第二定律 · 博查')
    expect(wrapper.find('[data-testid="generation-feedback"]').exists()).toBe(false)
  })

  it('counts the tool calls once answered and lays them out in the reasoning where they happened', async () => {
    const wrapper = mountMessage({ reasoning: '先读第二页再作答', tools: [READ, SEARCH] })
    const toggle = wrapper.find('[data-testid="message-reasoning-toggle"]')
    expect(toggle.text()).toBe('思考过程 · 2 次工具调用')
    await toggle.trigger('click')
    const panel = wrapper.find('[data-testid="message-reasoning-content"]')
    expect([...panel.element.children].map(node => node.matches('pre') ? `思考:${node.textContent}` : `工具:${node.dataset.tool}`))
      .toEqual(['思考:先读第二页', '工具:read_pages', '工具:web_search', '思考:再作答'])
    const calls = panel.findAll('[data-testid="tool-call"]')
    expect(calls[0].text()).toContain('读取第 2 页、第 3 页')
    expect(calls[0].text()).toContain('已完成')
    expect(calls[1].text()).toContain('联网搜索：牛顿第二定律 · 博查')
    const results = calls[1].findAll('[data-testid="tool-call-result"]')
    expect(results.map(link => [link.attributes('href'), link.find('.search-source-name').text(), link.find('.search-result-name').text()]))
      .toEqual([['https://example.com/newton', '示例百科', '牛顿运动定律'], ['https://www.other.org/x', 'other.org', '第二条']])
    expect(results[0].attributes('target')).toBe('_blank')
    expect(results[0].attributes('rel')).toContain('noopener')
  })

  it('shows a failed call with its reason and a search without results', async () => {
    const wrapper = mountMessage({
      reasoning: '',
      tools: [
        { id: 'f', name: 'web_search', status: 'failed', after: 0, query: '加速度', error: '所有搜索服务都失败了。' },
        { id: 'e', name: 'web_search', status: 'done', after: 0, query: '空', results: [] },
        { id: 'x', name: 'memory_recall', status: 'done', after: 0, query: '进度' },
      ],
    })
    await wrapper.find('[data-testid="message-reasoning-toggle"]').trigger('click')
    const calls = wrapper.findAll('[data-testid="tool-call"]')
    expect(calls[0].attributes('data-status')).toBe('failed')
    expect(calls[0].text()).toContain('调用失败')
    expect(calls[0].find('.tool-call-error').text()).toBe('所有搜索服务都失败了。')
    expect(calls[1].text()).toContain('没有找到结果')
    expect(calls[2].text()).toContain('查找学习记忆：进度')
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
