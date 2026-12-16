import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import DocumentFind from '@/components/Workspace/DocumentFind.vue'

it('starts at the focused page but numbers repeated hits in document order, even before text layers render', async () => {
  const pages = ['word', 'word word', '', 'word']
  const jumps = []
  const wrapper = mount(DocumentFind, {
    props: {
      host: document.createElement('div'), current: 2,
      document: { pdf: {
        numPages: pages.length,
        getPage: page => ({ getTextContent: async () => ({ items: [{ str: pages[page - 1] }] }) }),
      } },
      revealPage: async page => { jumps.push(page); return true },
    },
  })
  try {
    await wrapper.vm.open()
    const input = wrapper.get('input')
    const count = () => wrapper.get('[data-testid="pdf-find-count"]').text()
    await input.setValue('word')
    await input.trigger('keydown', { key: 'Enter' })
    await expect.poll(count).toBe('2 / 4')
    expect(jumps.at(-1)).toBe(2)
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(count()).toBe('2 / 4')
    await input.trigger('keydown', { key: 'Enter' })
    expect(count()).toBe('3 / 4')
    await input.trigger('keydown', { key: 'Enter' })
    expect(count()).toBe('4 / 4')
    expect(jumps.at(-1)).toBe(4)
    await input.trigger('keydown', { key: 'Enter' })
    expect(count()).toBe('1 / 4')
    expect(jumps.at(-1)).toBe(1)
    await input.trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(count()).toBe('4 / 4')
    expect(jumps.at(-1)).toBe(4)
  } finally {
    wrapper.unmount()
  }
})
