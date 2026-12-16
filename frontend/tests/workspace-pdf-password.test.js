import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { expect, it, vi } from 'vitest'
import PdfPassword from '@/components/Workspace/PdfPassword.vue'

it('uses a fresh field for each unlock attempt and cancels any pending challenge on close', async () => {
  const prompt = mount(PdfPassword, { attachTo: document.body, global: { stubs: { teleport: true } } })
  const respond = vi.fn()
  const ask = async incorrect => {
    prompt.vm.ask({ fileName: 'lesson.pdf', incorrect, respond })
    await nextTick()
    await nextTick()
    return prompt.get('input')
  }
  try {
    const first = await ask(false)
    expect(first.attributes('type')).toBe('password')
    await first.setValue('first try')
    await first.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(respond).not.toHaveBeenCalled()
    await first.trigger('keydown', { key: 'Enter' })
    expect(respond).toHaveBeenLastCalledWith('first try')
    const retry = await ask(true)
    expect(retry.element.value).toBe('')
    expect(prompt.get('[role="alert"]').text()).not.toContain('first try')
    await retry.setValue('  keep spaces  ')
    await retry.trigger('keydown', { key: 'Enter' })
    expect(respond).toHaveBeenLastCalledWith('  keep spaces  ')
    await ask(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(respond).toHaveBeenLastCalledWith(null)
    await ask(false)
  } finally {
    prompt.unmount()
  }
  expect(respond.mock.calls).toEqual([['first try'], ['  keep spaces  '], [null], [null]])
})
