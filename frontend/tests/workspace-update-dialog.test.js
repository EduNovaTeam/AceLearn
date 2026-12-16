import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { locale } from '@/i18n/Index.js'
import UpdateDialog from '@/components/Workspace/UpdateDialog.vue'

beforeEach(() => { locale.value = 'zh-CN' })

const mounted = []
function mountDialog(bridge, overrides = {}) {
  if (bridge) Object.defineProperty(window, 'deckrush', { value: bridge, configurable: true })
  const prepare = overrides.prepare ?? vi.fn(async () => {})
  const resume = overrides.resume ?? vi.fn(async () => {})
  const wrapper = mount(UpdateDialog, {
    props: { prepare, resume },
    attachTo: document.body,
    global: { stubs: { teleport: true } },
  })
  mounted.push(wrapper)
  return { wrapper, prepare, resume }
}

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  delete window.deckrush
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/**
 * In-page stand-in for the preload update bridge: holds one snapshot, pushes events to the subscribed renderer
 * and records download/install calls. `emit` is what the real main process does when electron-updater reports.
 */
function createBridge(initial, options = {}) {
  const listeners = new Set()
  const calls = []
  let snapshot = initial
  const bridge = {
    calls,
    emit(next) {
      snapshot = { ...next, revision: (snapshot?.revision ?? 0) + 1 }
      for (const listener of [...listeners]) listener(snapshot)
    },
    async getUpdateState() {
      if (options.beforeSnapshot) {
        await options.beforeSnapshot()
        return initial
      }
      return snapshot
    },
    onUpdateState(listener) {
      listeners.add(listener)
      options.onSubscribe?.(bridge)
      return () => listeners.delete(listener)
    },
    async dismissUpdate() {
      bridge.emit({ status: 'dismissed' })
    },
    async downloadUpdate() {
      calls.push('download')
      if (options.downloadFails > 0) {
        options.downloadFails -= 1
        throw new Error('offline')
      }
      if (options.emitDownload !== false) bridge.emit({ status: 'downloading', percent: 0, version: snapshot?.version })
    },
    async installUpdate() {
      calls.push('install')
      if (options.installFails > 0) {
        options.installFails -= 1
        throw new Error('installer failed')
      }
      bridge.emit({ status: 'installing', version: snapshot?.version })
    },
  }
  return bridge
}

it('offers the update, and 稍后提醒 only dismisses this run without downloading', async () => {
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  const { wrapper } = mountDialog(bridge)
  await flushPromises()

  const dialog = wrapper.get('[data-testid="update-dialog"]')
  expect(dialog.text()).toContain('新版本 v9.9.9 已发布')
  await wrapper.get('[data-testid="update-later"]').trigger('click')
  await nextTick()
  expect(wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
  expect(bridge.calls).toEqual([])
  const reloaded = mountDialog(bridge)
  await flushPromises()
  expect(reloaded.wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
})

it.each([
  ['offer', { status: 'available' }, 'update-start'],
  ['download error', { status: 'error', error: 'download' }, 'update-retry'],
  ['installer error', { status: 'error', error: 'install' }, 'update-retry'],
])('ignores retained %s controls before and after Later acknowledgement', async (_, state, button) => {
  const bridge = createBridge({ revision: 1, version: '9.9.9', ...state })
  const ack = Promise.withResolvers()
  vi.spyOn(bridge, 'dismissUpdate').mockImplementationOnce(async () => {
    await ack.promise
    bridge.emit({ status: 'dismissed' })
  })
  const { wrapper, prepare, resume } = mountDialog(bridge)
  await flushPromises()
  const action = wrapper.get(`[data-testid="${button}"]`).element
  wrapper.get('[data-testid="update-later"]').element.click()
  // Dispatch in the same tick, before Vue tears down the stub. Chrome covers actual CSS leave timing.
  expect(action.isConnected).toBe(true)
  action.click()
  ack.resolve()
  await ack.promise
  await nextTick()
  expect(bridge.dismissUpdate).toHaveBeenCalledTimes(1)
  action.click()
  await flushPromises()
  expect(prepare).not.toHaveBeenCalled()
  expect(resume).not.toHaveBeenCalled()
  expect(bridge.calls).toEqual([])
})

it('ignores retained controls after unmount without acquiring or releasing an unrelated lock', async () => {
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  const dismiss = vi.spyOn(bridge, 'dismissUpdate')
  const { wrapper, prepare, resume } = mountDialog(bridge)
  await flushPromises()
  const start = wrapper.get('[data-testid="update-start"]').element
  bridge.emit({ status: 'error', error: 'install' })
  await nextTick()
  const retry = wrapper.get('[data-testid="update-retry"]').element
  const later = wrapper.get('[data-testid="update-later"]').element
  wrapper.unmount()
  mounted.splice(mounted.indexOf(wrapper), 1)
  start.click()
  retry.click()
  later.click()
  await flushPromises()
  expect(dismiss).not.toHaveBeenCalled()
  expect(prepare).not.toHaveBeenCalled()
  expect(resume).not.toHaveBeenCalled()
  expect(bridge.calls).toEqual([])
})

it.each(['unmount', 'dismissed', 'rejected'])('releases an acquired checkpoint exactly once on %s while waiting for the installer', async reason => {
  const bridge = createBridge({ revision: 2, status: 'downloaded', version: '9.9.9' })
  const launch = Promise.withResolvers()
  const install = vi.spyOn(bridge, 'installUpdate').mockReturnValueOnce(launch.promise)
  const { wrapper, prepare, resume } = mountDialog(bridge)
  await flushPromises()
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(install).toHaveBeenCalledTimes(1)
  expect(resume).not.toHaveBeenCalled()
  if (reason === 'unmount') {
    wrapper.unmount()
    mounted.splice(mounted.indexOf(wrapper), 1)
  } else if (reason === 'dismissed') bridge.emit({ status: 'dismissed' })
  launch.reject(new Error('Update dismissed.'))
  await flushPromises()
  expect(resume).toHaveBeenCalledTimes(1)
  if (reason === 'rejected') bridge.emit({ status: 'dismissed' })
  await nextTick()
  expect(resume).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[data-testid="update-dialog"]')).toBeNull()
})

it('does not replay a verified download after a failed save, Later and a renderer reload', async () => {
  const bridge = createBridge({ revision: 2, status: 'downloaded', version: '9.9.9' })
  const { wrapper, resume } = mountDialog(bridge, { prepare: async () => { throw new Error('save failed') } })
  await flushPromises()
  expect(wrapper.get('[data-testid="update-error"]').text()).toContain('save failed')
  expect(resume).toHaveBeenCalledTimes(1)
  await wrapper.get('[data-testid="update-later"]').trigger('click')
  await flushPromises()
  wrapper.unmount()
  mounted.splice(mounted.indexOf(wrapper), 1)
  const reloaded = mountDialog(bridge)
  await flushPromises()
  expect(reloaded.wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
  expect(reloaded.prepare).not.toHaveBeenCalled()
  expect(bridge.calls).toEqual([])
})

it('releases a pending save without installing when a dismissal supersedes a downloaded snapshot', async () => {
  const pending = Promise.withResolvers()
  const bridge = createBridge({ revision: 2, status: 'downloaded', version: '9.9.9' })
  const { wrapper, resume } = mountDialog(bridge, { prepare: () => pending.promise })
  await flushPromises()
  expect(wrapper.get('[data-testid="update-preparing"]').text()).toContain('等待当前生成和翻译完成')
  bridge.emit({ status: 'dismissed' })
  pending.resolve()
  await flushPromises()
  expect(resume).toHaveBeenCalledTimes(1)
  expect(wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
  expect(bridge.calls).toEqual([])
})

it('keeps the prompt actionable when the main process did not accept Later', async () => {
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  vi.spyOn(bridge, 'dismissUpdate').mockRejectedValueOnce(new Error('unavailable'))
  const { wrapper } = mountDialog(bridge)
  await flushPromises()
  await wrapper.get('[data-testid="update-later"]').trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="update-later"]').trigger('click')
  await flushPromises()
  expect(wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
  expect(bridge.calls).toEqual([])
})

it('ignores a stale snapshot that resolves after a newer event', async () => {
  let releaseSnapshot
  const bridge = createBridge(
    { revision: 1, status: 'available', version: '9.9.9' },
    {
      beforeSnapshot: () => new Promise((resolve) => { releaseSnapshot = resolve }),
      onSubscribe: api => api.emit({ status: 'downloading', percent: 42, version: '9.9.9' }),
    },
  )
  const { wrapper } = mountDialog(bridge)
  await flushPromises()

  // The event (revision 2) wins while the snapshot (revision 1) is still on its way.
  expect(wrapper.get('[data-testid="update-progress"]').text()).toContain('42%')
  releaseSnapshot()
  await flushPromises()
  expect(wrapper.get('[data-testid="update-progress"]').text()).toContain('42%')
  expect(wrapper.find('[data-testid="update-start"]').exists()).toBe(false)
})

it('installs only after the download finished and the session was saved', async () => {
  const order = []
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  const prepare = vi.fn(async () => { order.push('prepare') })
  const install = vi.spyOn(bridge, 'installUpdate').mockImplementation(async () => {
    order.push('install')
    bridge.emit({ status: 'installing', version: '9.9.9' })
  })
  const { wrapper } = mountDialog(bridge, { prepare })
  await flushPromises()

  await wrapper.get('[data-testid="update-start"]').trigger('click')
  await flushPromises()
  expect(bridge.calls).toContain('download')
  expect(install).not.toHaveBeenCalled()
  expect(wrapper.find('[data-testid="update-downloading"]').exists()).toBe(true)

  bridge.emit({ status: 'downloading', percent: 42, version: '9.9.9' })
  await flushPromises()
  expect(wrapper.get('[data-testid="update-progress"]').text()).toContain('42%')

  bridge.emit({ status: 'downloaded', version: '9.9.9' })
  await flushPromises()
  await flushPromises()
  expect(order).toEqual(['prepare', 'install'])
  expect(wrapper.get('[data-testid="update-installing"]').text()).toContain('正在打开安装程序')
  // The native installer owns completion; the renderer never claims the update finished.
  expect(wrapper.text()).not.toContain('更新完成')
})

it('releases the session and offers retry when saving before install fails', async () => {
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  const prepare = vi.fn(async () => { throw new Error('保存失败，保留当前会话') })
  const resume = vi.fn(async () => {})
  const install = vi.fn(async () => { bridge.emit({ status: 'installing', version: '9.9.9' }) })
  bridge.installUpdate = install
  const { wrapper } = mountDialog(bridge, { prepare, resume })
  await flushPromises()

  bridge.emit({ status: 'downloaded', version: '9.9.9' })
  await flushPromises()
  await flushPromises()
  expect(resume).toHaveBeenCalledTimes(1)
  expect(install).not.toHaveBeenCalled()
  expect(wrapper.get('[data-testid="update-error"]').text()).toContain('保存失败，保留当前会话')

  prepare.mockResolvedValue(undefined)
  await wrapper.get('[data-testid="update-retry"]').trigger('click')
  await flushPromises()
  await flushPromises()
  expect(prepare).toHaveBeenCalledTimes(2)
  expect(install).toHaveBeenCalledTimes(1)
  expect(wrapper.find('[data-testid="update-installing"]').exists()).toBe(true)
})

it('keeps the session after an install failure and retries the installer', async () => {
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  const prepare = vi.fn(async () => {})
  const resume = vi.fn(async () => {})
  let attempts = 0
  bridge.installUpdate = vi.fn(async () => {
    attempts += 1
    if (attempts === 1) throw new Error('installer failed')
    bridge.emit({ status: 'installing', version: '9.9.9' })
  })
  const { wrapper } = mountDialog(bridge, { prepare, resume })
  await flushPromises()

  bridge.emit({ status: 'downloaded', version: '9.9.9' })
  await flushPromises()
  await flushPromises()
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(resume).toHaveBeenCalledTimes(1)
  expect(wrapper.get('[data-testid="update-error"]').text()).toContain('无法开始安装')

  await wrapper.get('[data-testid="update-retry"]').trigger('click')
  await flushPromises()
  await flushPromises()
  expect(prepare).toHaveBeenCalledTimes(2)
  expect(bridge.installUpdate).toHaveBeenCalledTimes(2)
  expect(wrapper.find('[data-testid="update-installing"]').exists()).toBe(true)
})

it('shows a download failure and retries the download instead of the installer', async () => {
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  const install = vi.fn()
  bridge.installUpdate = install
  const { wrapper } = mountDialog(bridge)
  await flushPromises()

  bridge.emit({ status: 'error', error: 'download', version: '9.9.9' })
  await flushPromises()
  expect(wrapper.get('[data-testid="update-error"]').text()).toContain('下载更新失败')

  await wrapper.get('[data-testid="update-retry"]').trigger('click')
  await flushPromises()
  expect(bridge.calls).toEqual(['download'])
  expect(install).not.toHaveBeenCalled()
  expect(wrapper.find('[data-testid="update-downloading"]').exists()).toBe(true)
})

it('stays absent without the desktop update bridge', async () => {
  const { wrapper } = mountDialog(null)
  await flushPromises()
  expect(wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
})

it('waits for the actual session checkpoint before invoking installation', async () => {
  let finishSaving
  const pending = new Promise(resolve => { finishSaving = resolve })
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  const prepare = vi.fn(() => pending)
  const { wrapper } = mountDialog(bridge, { prepare })
  await flushPromises()
  await wrapper.get('[data-testid="update-start"]').trigger('click')
  bridge.emit({ status: 'downloaded', version: '9.9.9' })
  await flushPromises()
  expect(wrapper.get('[data-testid="update-preparing"]').text()).toContain('等待当前生成和翻译完成')
  expect(bridge.calls).toEqual(['download'])
  finishSaving()
  await flushPromises()
  expect(bridge.calls).toEqual(['download', 'install'])
  bridge.emit({ status: 'downloaded', version: '9.9.9' })
  await flushPromises()
  expect(bridge.calls).toEqual(['download', 'install'])
})

it('resumes on an asynchronous installer error even after installUpdate resolved', async () => {
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  const { wrapper, resume } = mountDialog(bridge)
  await flushPromises()
  await wrapper.get('[data-testid="update-start"]').trigger('click')
  bridge.emit({ status: 'downloaded', version: '9.9.9' })
  await flushPromises()
  expect(wrapper.find('[data-testid="update-installing"]').exists()).toBe(true)
  bridge.emit({ status: 'error', error: 'install', version: '9.9.9' })
  await flushPromises()
  expect(resume).toHaveBeenCalledTimes(1)
  expect(wrapper.get('[data-testid="update-error"]').text()).toContain('无法开始安装')
  await wrapper.get('[data-testid="update-retry"]').trigger('click')
  await flushPromises()
  expect(bridge.calls).toEqual(['download', 'install', 'install'])
})

it('does not install if the dialog unmounts while progress is being saved', async () => {
  let finishSaving
  const pending = new Promise(resolve => { finishSaving = resolve })
  const bridge = createBridge({ revision: 1, status: 'available', version: '9.9.9' })
  const { wrapper, resume } = mountDialog(bridge, { prepare: () => pending })
  await flushPromises()
  await wrapper.get('[data-testid="update-start"]').trigger('click')
  bridge.emit({ status: 'downloaded', version: '9.9.9' })
  await flushPromises()
  wrapper.unmount()
  mounted.splice(mounted.indexOf(wrapper), 1)
  finishSaving()
  await flushPromises()
  bridge.emit({ status: 'downloaded', version: '9.9.9' })
  await flushPromises()
  expect(resume).toHaveBeenCalledTimes(1)
  expect(bridge.calls).toEqual(['download'])
})

it('does not discard an update event when the pending unsupported snapshot resolves to null', async () => {
  let resolveSnapshot
  const bridge = createBridge(null, {
    beforeSnapshot: () => new Promise(resolve => { resolveSnapshot = resolve }),
    onSubscribe: api => api.emit({ status: 'available', version: '9.9.9' }),
  })
  const { wrapper } = mountDialog(bridge)
  await flushPromises()
  resolveSnapshot()
  await flushPromises()
  expect(wrapper.get('[data-testid="update-offer"]').text()).toContain('9.9.9')
})
