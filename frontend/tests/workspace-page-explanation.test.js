import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { locale } from '@/i18n/Index.js'
import PageExplanation from '@/components/Workspace/PageExplanation.vue'

beforeEach(() => { locale.value = 'zh-CN' })

const mounted = []
function mountPanel(presentation, props = {}) {
  const wrapper = mount(PageExplanation, {
    props: { page: 2, presentation, ...props },
    attachTo: document.body,
  })
  mounted.push(wrapper)
  return wrapper
}
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

const message = (overrides = {}) => ({
  id: 'm1', role: 'assistant', kind: 'explain', pageNumber: 2, status: 'completed', content: '这一页讲解', ...overrides,
})
const panel = (wrapper) => wrapper.find('[data-testid="page-explanation"]')
const buttons = (wrapper) => wrapper.findAll('button').map(button => button.text())

describe('PageExplanation', () => {
  it('offers 「讲解本页」 for the focused page when it was never explained', async () => {
    const wrapper = mountPanel(null)
    expect(wrapper.find('[data-testid="explanation-title"]').text()).toBe('第 2 页讲解')
    expect(wrapper.find('[data-testid="explanation-empty"]').text()).toContain('这一页还没有讲解')
    await wrapper.find('[data-testid="explanation-start"]').trigger('click')
    expect(wrapper.emitted('explain')).toEqual([[2]])

    await wrapper.setProps({ disabled: true })
    expect(wrapper.find('[data-testid="explanation-start"]').attributes('disabled')).toBeDefined()
  })

  it('shows only a centred spinner while waiting for the first token', () => {
    const wrapper = mountPanel({ formal: null, draft: null, busy: true })
    expect(panel(wrapper).attributes('data-page')).toBe('2')
    expect(panel(wrapper).attributes('aria-busy')).toBe('true')
    expect(wrapper.find('[data-testid="explanation-spinner"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="explanation-message"]').exists()).toBe(false)
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('renders the answer text as a quote source without actions', () => {
    const wrapper = mountPanel({ formal: message(), draft: null, busy: false })
    const article = wrapper.find('[data-testid="explanation-message"]')
    expect(article.attributes('data-status')).toBe('completed')
    expect(article.attributes('data-quote-root')).toBeDefined()
    expect(article.attributes('data-quote-kind')).toBe('explanation')
    expect(article.attributes('data-quote-page')).toBe('2')
    expect(article.attributes('data-quote-message')).toBe('m1')
    expect(article.text()).toContain('这一页讲解')
    expect(panel(wrapper).attributes('aria-busy')).toBe('false')
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('keeps streaming text instead of the spinner once the first token arrived', () => {
    const wrapper = mountPanel({ formal: null, draft: message({ status: 'pending', content: '正在讲解' }), busy: true })
    expect(wrapper.find('[data-testid="explanation-spinner"]').exists()).toBe(false)
    const articles = wrapper.findAll('[data-testid="explanation-message"]')
    expect(articles).toHaveLength(1)
    expect(articles[0].attributes('data-status')).toBe('pending')
    expect(wrapper.text()).toContain('正在讲解')
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('offers a retry when only a failed draft exists', async () => {
    const wrapper = mountPanel({
      formal: null,
      draft: message({ status: 'error', content: '', error: '讲解失败，请重试' }),
      busy: false,
    })
    const articles = wrapper.findAll('[data-testid="explanation-message"]')
    expect(articles).toHaveLength(1)
    expect(articles[0].attributes('data-status')).toBe('error')
    expect(articles[0].text()).toContain('尚未产生讲解')
    expect(articles[0].text()).toContain('讲解失败，请重试')

    expect(buttons(wrapper)).toEqual(['重新讲解'])
    await wrapper.find('[data-testid="explanation-retry"]').trigger('click')
    expect(wrapper.emitted('explain')).toEqual([[2]])
  })

  it('stacks a failed regeneration under the formal explanation without a retry', () => {
    const wrapper = mountPanel({
      formal: message({ id: 'formal', content: '正式讲解' }),
      draft: message({ id: 'draft', status: 'error', content: '', error: '讲解失败' }),
      busy: false,
    })
    const articles = wrapper.findAll('[data-testid="explanation-message"]')
    expect(articles).toHaveLength(2)
    expect(articles[0].text()).toContain('正式讲解')
    expect(articles[0].classes()).not.toContain('is-draft')
    expect(articles[1].classes()).toContain('is-draft')
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('shows the stopped status on a stopped explanation', () => {
    const wrapper = mountPanel({ formal: null, draft: message({ status: 'stopped', content: '已收到部分' }), busy: false })
    expect(wrapper.find('[data-testid="explanation-message"]').attributes('data-status')).toBe('stopped')
    expect(wrapper.text()).toContain('已收到部分')
    expect(wrapper.text()).toContain('已停止')
  })

  it('points to another page whose explanation is being generated', async () => {
    const wrapper = mountPanel(null, { explainingPage: 5, disabled: true })
    const link = wrapper.find('[data-testid="explanation-elsewhere"]')
    expect(link.text()).toContain('第 5 页讲解生成中')
    await link.trigger('click')
    expect(wrapper.emitted('reveal-page')).toEqual([[5]])

    await wrapper.setProps({ explainingPage: 2, presentation: { formal: null, draft: null, busy: true } })
    expect(wrapper.find('[data-testid="explanation-elsewhere"]').exists()).toBe(false)
  })
})
