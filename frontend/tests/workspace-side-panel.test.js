import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { locale } from '@/i18n/Index.js'
import { CHAT_PANEL, EXPLANATION_PANEL } from '@/lib/layout/panels.js'
import SidePanel from '@/components/Workspace/SidePanel.vue'

beforeEach(() => { locale.value = 'zh-CN' })

const mounted = []
function mountPanel(props = {}) {
  const wrapper = mount(SidePanel, {
    props: {
      name: 'chat',
      side: 'right',
      spec: CHAT_PANEL,
      preferences: { collapsed: false, width: 500 },
      width: 500,
      max: 600,
      onChange: vi.fn(),
      ...props,
    },
    slots: { default: () => '面板内容' },
    attachTo: document.body,
  })
  mounted.push(wrapper)
  return wrapper
}
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

function pointer(target, type, x, id = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 })
  Object.defineProperty(event, 'pointerId', { value: id })
  target.dispatchEvent(event)
}

const slotStyle = (wrapper, name = 'chat') => wrapper.find(`[data-testid="${name}-slot"]`).attributes('style')

describe('SidePanel', () => {
  it('is a column exactly as wide as the panel, with the resize separator on its divider', () => {
    const wrapper = mountPanel()
    expect(slotStyle(wrapper)).toContain('--panel-width: 500px')
    expect(slotStyle(wrapper)).toMatch(/(^|;\s*)width: 500px/)
    expect(wrapper.find('[data-testid="chat-panel"]').attributes('aria-label')).toBe('对话面板')

    const separator = wrapper.find('[role="separator"]')
    expect(separator.attributes('aria-orientation')).toBe('vertical')
    expect(separator.attributes('aria-valuemin')).toBe('320')
    expect(separator.attributes('aria-valuemax')).toBe('720')
    expect(separator.attributes('aria-valuenow')).toBe('500')
  })

  it('collapses from its button to a 44px strip and expands from the button on the strip', async () => {
    const wrapper = mountPanel()
    expect(wrapper.find('[data-testid="chat-collapse"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-expand"]').exists()).toBe(false)

    await wrapper.find('[data-testid="chat-collapse"]').trigger('click')
    expect(wrapper.props('onChange')).toHaveBeenCalledWith({ collapsed: true })
    expect(wrapper.emitted('toggled')).toEqual([[true]])

    await wrapper.setProps({ preferences: { collapsed: true, width: 500 } })
    // 收起 = 列宽缩到 44px 竖栏；内容保持宽度滑出并且不可交互，展开键在竖栏上，分隔线不可拖。
    expect(wrapper.find('[data-testid="chat-panel"]').classes()).toContain('collapsed')
    expect(slotStyle(wrapper)).toMatch(/(^|;\s*)width: 44px/)
    expect(wrapper.find('.side-body').attributes('aria-hidden')).toBe('true')
    expect(wrapper.find('.side-body').attributes('inert')).toBeDefined()
    expect(wrapper.find('[role="separator"]').exists()).toBe(false)

    await wrapper.find('[data-testid="chat-expand"]').trigger('click')
    expect(wrapper.props('onChange')).toHaveBeenLastCalledWith({ collapsed: false })
    expect(wrapper.emitted('toggled').at(-1)).toEqual([false])
  })

  it('keeps its content mounted while collapsed', () => {
    const wrapper = mountPanel({ preferences: { collapsed: true, width: 500 } })
    expect(wrapper.text()).toContain('面板内容')
  })

  it('marks a collapsed panel that is still generating', () => {
    const wrapper = mountPanel({ preferences: { collapsed: true, width: 500 }, generating: true })
    const badge = wrapper.find('[role="status"]')
    expect(badge.exists()).toBe(true)
    expect(badge.attributes('aria-label')).toBe('回答生成中')
  })

  it('resizes from the keyboard within the drag limit and resets on double click', async () => {
    const wrapper = mountPanel()
    const separator = wrapper.find('[role="separator"]')

    await separator.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.props('onChange')).toHaveBeenLastCalledWith({ width: 516 })
    await separator.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.props('onChange')).toHaveBeenLastCalledWith({ width: 484 })
    await separator.trigger('keydown', { key: 'Enter' })
    expect(wrapper.props('onChange')).toHaveBeenCalledTimes(2)

    await wrapper.setProps({ width: 595 })
    await separator.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.props('onChange')).toHaveBeenLastCalledWith({ width: 600 })

    await separator.trigger('dblclick')
    expect(wrapper.props('onChange')).toHaveBeenLastCalledWith({ width: 400 })
  })

  it('follows a pointer drag live and commits it once, on release, never past the limit', async () => {
    const wrapper = mountPanel()
    const separator = wrapper.find('[role="separator"]')
    const onChange = wrapper.props('onChange')

    pointer(separator.element, 'pointerdown', 800)
    await nextTick()
    pointer(separator.element, 'pointermove', 750)
    await nextTick()
    expect(wrapper.find('[data-testid="chat-slot"]').classes()).toContain('resizing')
    expect(slotStyle(wrapper)).toMatch(/(^|;\s*)width: 550px/)
    expect(onChange).not.toHaveBeenCalled()

    pointer(separator.element, 'pointermove', 500)
    await nextTick()
    expect(slotStyle(wrapper)).toContain('--panel-width: 600px')

    pointer(separator.element, 'pointerup', 500)
    await nextTick()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith({ width: 600 })
    expect(wrapper.find('[data-testid="chat-slot"]').classes()).not.toContain('resizing')
  })

  it('mirrors the left explanation column: dragging and arrows towards the preview widen it', async () => {
    const wrapper = mountPanel({
      name: 'explanation',
      side: 'left',
      spec: EXPLANATION_PANEL,
      preferences: { collapsed: false, width: 380 },
      width: 380,
      max: 500,
    })
    expect(wrapper.find('[data-testid="explanation-panel"]').attributes('aria-label')).toBe('每页讲解')
    expect(wrapper.find('[data-testid="explanation-slot"]').classes()).toContain('side-left')
    const separator = wrapper.find('[role="separator"]')
    await separator.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.props('onChange')).toHaveBeenLastCalledWith({ width: 396 })

    pointer(separator.element, 'pointerdown', 400)
    pointer(separator.element, 'pointermove', 440)
    pointer(separator.element, 'pointerup', 440)
    await nextTick()
    expect(wrapper.props('onChange')).toHaveBeenLastCalledWith({ width: 420 })

    await wrapper.setProps({ preferences: { collapsed: true, width: 420 } })
    expect(wrapper.find('[data-testid="explanation-expand"]').attributes('aria-label')).toBe('展开讲解')
  })
})
