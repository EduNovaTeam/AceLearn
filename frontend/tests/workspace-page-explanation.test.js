import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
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
/** Buttons in the panel body (the header always has the page list). */
const body = (wrapper) => wrapper.find('[data-testid="explanation-scroll"]')
const buttons = (wrapper) => body(wrapper).findAll('button').map(button => button.text())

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
    expect(body(wrapper).findAll('button')).toHaveLength(0)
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
    expect(body(wrapper).findAll('button')).toHaveLength(0)
  })

  it('keeps streaming text instead of the spinner once the first token arrived', () => {
    const wrapper = mountPanel({ formal: null, draft: message({ status: 'pending', content: '正在讲解' }), busy: true })
    expect(wrapper.find('[data-testid="explanation-spinner"]').exists()).toBe(false)
    const articles = wrapper.findAll('[data-testid="explanation-message"]')
    expect(articles).toHaveLength(1)
    expect(articles[0].attributes('data-status')).toBe('pending')
    expect(wrapper.text()).toContain('正在讲解')
    expect(body(wrapper).findAll('button')).toHaveLength(0)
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
    expect(body(wrapper).findAll('button')).toHaveLength(0)
  })

  it('shows the stopped status on a stopped explanation', () => {
    const wrapper = mountPanel({ formal: null, draft: message({ status: 'stopped', content: '已收到部分' }), busy: false })
    expect(wrapper.find('[data-testid="explanation-message"]').attributes('data-status')).toBe('stopped')
    expect(wrapper.text()).toContain('已收到部分')
    expect(wrapper.text()).toContain('已停止')
  })

  it('lists every page at the top right: explained pages regenerate, the others are greyed and generate', async () => {
    const pages = [
      { page: 1, label: '第 1 页', state: 'done' },
      { page: 2, label: '第 2 页', state: 'none' },
      { page: 3, label: '第 3 页', state: 'busy' },
    ]
    const wrapper = mountPanel(null, { pages })
    await wrapper.find('[data-testid="explanation-pages"]').trigger('click')
    await flushPromises()
    const rows = [...document.querySelectorAll('[data-testid="explanation-page-item"]')]
    expect(rows.map(row => [row.dataset.page, row.dataset.state, row.textContent.trim()])).toEqual([
      ['1', 'done', '第 1 页'], ['2', 'none', '第 2 页'], ['3', 'busy', '第 3 页'],
    ])
    expect(rows[1].classList).toContain('is-none')
    expect(rows[1].classList).toContain('is-current')
    // The page being explained shows a spinner instead of an action.
    expect(rows[2].querySelector('[data-testid="explanation-page-action"]')).toBeNull()
    expect(rows[2].querySelector('[data-testid="explanation-page-busy"]')).not.toBeNull()
    expect(rows[0].querySelector('[data-testid="explanation-page-action"]').getAttribute('aria-label')).toBe('重新讲解「第 1 页」')
    expect(rows[1].querySelector('[data-testid="explanation-page-action"]').getAttribute('aria-label')).toBe('讲解「第 2 页」')

    rows[0].querySelector('[data-testid="explanation-page-action"]').click()
    rows[1].querySelector('[data-testid="explanation-page-action"]').click()
    expect(wrapper.emitted('explain')).toEqual([[1], [2]])
    rows[2].querySelector('.page-menu-label').click()
    expect(wrapper.emitted('reveal-page')).toEqual([[3]])
  })
})
