import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { locale } from '@/i18n/Index.js'

const mocks = vi.hoisted(() => {
  const message = { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }
  return { message }
})
vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useMessage: () => mocks.message }
})

import UploadPanel from '@/components/Workspace/UploadPanel.vue'

beforeEach(() => { locale.value = 'zh-CN' })

const mounted = []
function mountUpload({ disabled = false, ...methods } = {}) {
  const coordinator = { upload: vi.fn(async () => 'session-1'), ...methods }
  const wrapper = mount(UploadPanel, { props: { coordinator, disabled }, attachTo: document.body })
  mounted.push(wrapper)
  return { wrapper, coordinator }
}
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  mocks.message.error.mockClear()
  mocks.message.warning.mockClear()
})

const file = (name, type = '') => new File(['content'], name, { type })

/** 模拟用户在隐藏文件输入框里选中文件（naive-ui 的 NUpload 走 input change）。 */
async function select(wrapper, files) {
  const input = wrapper.find('input[type="file"]')
  expect(input.exists()).toBe(true)
  Object.defineProperty(input.element, 'files', { value: files, configurable: true })
  input.element.dispatchEvent(new Event('change', { bubbles: true }))
  await flushPromises()
  await flushPromises()
}

describe('UploadPanel', () => {
  it('renders the single courseware upload with the accepted formats', async () => {
    const { wrapper } = mountUpload()
    expect(wrapper.text()).toContain('课件速读')
    expect(wrapper.text()).toContain('点击或拖动到这里打开')
    expect(wrapper.text()).not.toContain('MB')
    expect(wrapper.find('[data-testid="upload-dragger"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('PDF')
    // 考试速成课 was removed: no mode switch, no exam upload zone.
    expect(wrapper.find('[data-testid="upload-mode"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="course-zone-exam"]').exists()).toBe(false)
    const promotion = wrapper.find('.upload-promotion')
    const link = promotion.find('a')
    expect(promotion.text()).toBe('使用更多更新更好的功能，试试 育星速学！')
    expect(link.text()).toBe('育星速学！')
    expect(link.attributes()).toMatchObject({ href: 'https://app.suxue.pro', target: '_blank', rel: 'noopener noreferrer' })
    locale.value = 'en'
    await flushPromises()
    expect(promotion.text()).toBe('For more, newer and better features, try 育星速学!')
  })

  it('rejects unsupported files with a message and never uploads them', async () => {
    const { wrapper, coordinator } = mountUpload()
    await select(wrapper, [file('笔记.txt', 'text/plain')])

    expect(mocks.message.error).toHaveBeenCalledWith('仅支持 PDF、PPT（.pptx）、Word（.docx）和 Markdown（.md）文件。')
    expect(coordinator.upload).not.toHaveBeenCalled()
    expect(wrapper.emitted('uploaded')).toBeUndefined()
  })

  it('asks legacy Office users to save as .pptx / .docx', async () => {
    const { wrapper, coordinator } = mountUpload()
    await select(wrapper, [file('旧课件.ppt')])

    expect(mocks.message.error).toHaveBeenCalledWith('暂不支持旧版 .ppt / .doc 文件，请另存为 .pptx / .docx 后再上传。')
    expect(coordinator.upload).not.toHaveBeenCalled()
  })

  it('opens documents of any size', async () => {
    const { wrapper, coordinator } = mountUpload()
    const huge = file('大课件.pdf', 'application/pdf')
    Object.defineProperty(huge, 'size', { value: 2 * 1024 * 1024 * 1024 })
    await select(wrapper, [huge])

    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(coordinator.upload).toHaveBeenCalledWith(huge)
  })

  it('uploads one PDF and reports the created session', async () => {
    const { wrapper, coordinator } = mountUpload()
    const pdf = file('讲义.pdf', 'application/pdf')
    await select(wrapper, [pdf])

    expect(coordinator.upload).toHaveBeenCalledTimes(1)
    expect(coordinator.upload.mock.calls[0][0].name).toBe('讲义.pdf')
    expect(wrapper.emitted('uploaded')).toEqual([['session-1']])
  })

  it('accepts .pptx by extension even without a MIME type', async () => {
    const { wrapper, coordinator } = mountUpload()
    await select(wrapper, [file('幻灯片.pptx')])

    expect(coordinator.upload).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('uploaded')).toEqual([['session-1']])
  })

  it('stays on the page when the coordinator cannot save the document', async () => {
    const { wrapper } = mountUpload({ upload: vi.fn(async () => null) })
    await select(wrapper, [file('讲义.pdf', 'application/pdf')])

    expect(wrapper.emitted('uploaded')).toBeUndefined()
  })

  it('warns when several files are dropped at once', async () => {
    const { wrapper, coordinator } = mountUpload()
    const dragger = wrapper.find('[data-testid="upload-dragger"]')
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { files: [file('a.pdf'), file('b.pdf')] } })
    dragger.element.dispatchEvent(event)
    await flushPromises()
    expect(mocks.message.warning).toHaveBeenCalledWith('一次只能打开 1 个文件，已使用第一个文件。')
    expect(coordinator.upload).not.toHaveBeenCalled()
  })

  it('disables the picker while the workspace is busy', () => {
    const { wrapper } = mountUpload({ disabled: true })
    expect(wrapper.find('[data-testid="upload-dragger"]').classes()).toContain('n-upload-dragger--disabled')
  })
})
