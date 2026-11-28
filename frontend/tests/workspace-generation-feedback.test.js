import { afterEach, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import GenerationFeedback from '@/components/Workspace/GenerationFeedback.vue'
import { locale } from '@/i18n/Index.js'

locale.value = 'zh-CN'
afterEach(() => { vi.useRealTimers() })

function byTestId(id) { return document.querySelector(`[data-testid="${id}"]`) }
function status() { return document.querySelector('[role="status"]').textContent }

it('shows only a spinner and rotating waiting copy even after a long wait', async () => {
  vi.useFakeTimers()
  const view = mount(GenerationFeedback, { attachTo: document.body })
  expect(status()).toBe('思考推理中')
  expect(byTestId('generation-skeleton')).toBeNull()
  expect(byTestId('generation-spinner').querySelector('.n-spin')).not.toBeNull()
  for (const label of ['分析中', '整理中', '推演中', '思考推理中']) {
    await vi.advanceTimersByTimeAsync(2500)
    expect(status()).toBe(label)
    expect(document.body.textContent).not.toMatch(/已生成/)
    expect(byTestId('generation-count')).toBeNull()
  }
  await vi.advanceTimersByTimeAsync(60000)
  expect(document.body.textContent).not.toMatch(/已生成/)
  expect(vi.getTimerCount()).toBe(1)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('hides on first visible body, cancels timers and never revives during finalization', async () => {
  vi.useFakeTimers()
  const view = mount(GenerationFeedback, { attachTo: document.body })
  await vi.advanceTimersByTimeAsync(3000)
  view.setProps({ hasVisibleContent: true })
  await view.vm.$nextTick()
  expect(byTestId('generation-feedback')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  view.setProps({ hasVisibleContent: false })
  await vi.advanceTimersByTimeAsync(10000)
  expect(byTestId('generation-feedback')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it('resets for a new request and cleans up waiting timers on cancellation or unmount', async () => {
  vi.useFakeTimers()
  const first = mount(GenerationFeedback, { attachTo: document.body })
  await vi.advanceTimersByTimeAsync(5000)
  expect(status()).toBe('整理中')
  first.unmount()
  const view = mount(GenerationFeedback, { attachTo: document.body })
  expect(status()).toBe('思考推理中')
  expect(byTestId('generation-count')).toBeNull()
  expect(vi.getTimerCount()).toBe(1)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not start timers for an already visible answer', async () => {
  vi.useFakeTimers()
  const visible = mount(GenerationFeedback, { props: { hasVisibleContent: true }, attachTo: document.body })
  expect(byTestId('generation-feedback')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  visible.unmount()
  const waiting = mount(GenerationFeedback, { attachTo: document.body })
  await vi.advanceTimersByTimeAsync(3000)
  expect(byTestId('generation-count')).toBeNull()
  expect(vi.getTimerCount()).toBe(1)
  waiting.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
