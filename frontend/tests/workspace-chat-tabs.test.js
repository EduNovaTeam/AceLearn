import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { locale } from '@/i18n/Index.js'
import ChatTabs from '@/components/Workspace/ChatTabs.vue'

beforeEach(() => { locale.value = 'zh-CN' })

const mounted = []
function mountTabs(props) {
  const wrapper = mount(ChatTabs, { props, attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

const TABS = [
  { id: 'a', title: '第一页的推导为什么成立', used: true, generating: false },
  { id: 'b', title: '新对话', used: false, generating: true },
]
const tabs = wrapper => wrapper.findAll('[data-testid="chat-tab"]')
const closeOf = (wrapper, index) => tabs(wrapper)[index].find('[data-testid="chat-tab-close"]')

describe('ChatTabs', () => {
  it('shows one tab per conversation, marks the open and the answering ones, and emits select and create', async () => {
    const wrapper = mountTabs({ tabs: TABS, activeId: 'a' })
    expect(tabs(wrapper).map(tab => tab.text())).toEqual(['第一页的推导为什么成立', '新对话'])
    expect(tabs(wrapper).map(tab => tab.attributes('data-conversation-id'))).toEqual(['a', 'b'])
    expect(tabs(wrapper)[0].classes()).toContain('active')
    expect(tabs(wrapper)[0].find('[role="tab"]').attributes('aria-selected')).toBe('true')
    expect(tabs(wrapper)[0].find('[role="tab"]').attributes('data-tooltip')).toBe('第一页的推导为什么成立')
    expect(tabs(wrapper).map(tab => tab.find('[data-testid="chat-tab-busy"]').exists())).toEqual([false, true])
    // The divider sits before the tabs, 「+」 right after them (outside the scrolling strip).
    const children = [...wrapper.element.children].map(child => child.className || child.dataset.testid)
    expect(children[0]).toBe('chat-tabs-divider')
    expect(wrapper.element.lastElementChild.dataset.testid).toBe('chat-tab-new')

    await tabs(wrapper)[1].find('[role="tab"]').trigger('click')
    await wrapper.find('[data-testid="chat-tab-new"]').trigger('click')
    expect(wrapper.emitted('select')).toEqual([['b']])
    expect(wrapper.emitted('create')).toHaveLength(1)
  })

  it('closes an unused tab at once and a tab with questions only on a second click', async () => {
    const wrapper = mountTabs({ tabs: TABS, activeId: 'a' })
    await closeOf(wrapper, 1).trigger('click')
    expect(wrapper.emitted('close')).toEqual([['b']])

    await closeOf(wrapper, 0).trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(tabs(wrapper)[0].classes()).toContain('confirming')
    expect(closeOf(wrapper, 0).attributes('aria-label')).toBe('再点一次关闭，并删除这个对话的问答')
    // Leaving the tab cancels the pending confirmation.
    await tabs(wrapper)[0].trigger('mouseleave')
    expect(tabs(wrapper)[0].classes()).not.toContain('confirming')
    await closeOf(wrapper, 0).trigger('click')
    await closeOf(wrapper, 0).trigger('click')
    expect(wrapper.emitted('close')).toEqual([['b'], ['a']])
  })

  it('offers no close button on the last tab and disables everything while the area is busy', () => {
    const single = mountTabs({ tabs: [TABS[0]], activeId: 'a' })
    expect(single.find('[data-testid="chat-tab-close"]').exists()).toBe(false)
    const busy = mountTabs({ tabs: TABS, activeId: 'a', disabled: true })
    expect(busy.findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
  })

  it('fades the side that has more tabs and turns a vertical wheel into sideways scrolling', async () => {
    const wrapper = mountTabs({ tabs: TABS, activeId: 'a' })
    const scroller = wrapper.find('[data-testid="chat-tabs-scroller"]')
    const element = scroller.element
    Object.defineProperty(element, 'clientWidth', { configurable: true, value: 200 })
    Object.defineProperty(element, 'scrollWidth', { configurable: true, value: 500 })
    expect(scroller.classes()).not.toContain('fade-end')

    await scroller.trigger('scroll')
    expect(scroller.classes()).toEqual(expect.arrayContaining(['fade-end']))
    expect(scroller.classes()).not.toContain('fade-start')

    const wheel = new WheelEvent('wheel', { deltaY: 120, cancelable: true })
    element.dispatchEvent(wheel)
    expect(wheel.defaultPrevented).toBe(true)
    expect(element.scrollLeft).toBe(120)
    await scroller.trigger('scroll')
    expect(scroller.classes()).toEqual(expect.arrayContaining(['fade-start', 'fade-end']))

    element.scrollLeft = 300
    await scroller.trigger('scroll')
    expect(scroller.classes()).toContain('fade-start')
    expect(scroller.classes()).not.toContain('fade-end')

    // Horizontal gestures keep their native behaviour.
    const sideways = new WheelEvent('wheel', { deltaX: 40, deltaY: 10, cancelable: true })
    element.dispatchEvent(sideways)
    expect(sideways.defaultPrevented).toBe(false)
  })

  it('scrolls a newly opened tab into view inside the bar', async () => {
    const wrapper = mountTabs({ tabs: TABS, activeId: 'a' })
    const element = wrapper.find('[data-testid="chat-tabs-scroller"]').element
    Object.defineProperty(element, 'clientWidth', { configurable: true, value: 200 })
    Object.defineProperty(element, 'scrollWidth', { configurable: true, value: 500 })
    element.scrollTo = vi.fn()
    const added = { id: 'c', title: '新对话', used: false, generating: false }
    await wrapper.setProps({ tabs: [...TABS, added], activeId: 'c' })
    await nextTick()
    const tab = element.querySelector('[data-conversation-id="c"]')
    Object.defineProperty(tab, 'offsetLeft', { configurable: true, value: 400 })
    Object.defineProperty(tab, 'offsetWidth', { configurable: true, value: 80 })
    await wrapper.setProps({ activeId: 'b' })
    await wrapper.setProps({ activeId: 'c' })
    expect(element.scrollTo).toHaveBeenLastCalledWith({ left: 400 + 80 + 24 - 200, behavior: 'smooth' })
  })
})
