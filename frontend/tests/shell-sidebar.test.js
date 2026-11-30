import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

const mocks = vi.hoisted(() => {
  const message = { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }
  const router = { push: vi.fn(), replace: vi.fn() }
  const appSettings = { settings: null, loadError: null, loading: null }
  return { message, router, appSettings }
})

const routeState = vi.hoisted(() => ({ route: null }))

vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useMessage: () => mocks.message }
})
vi.mock('vue-router', async () => {
  // The route is MainPage's only session source; a reactive object drives watch(routeSessionId).
  const { reactive } = await import('vue')
  const route = reactive({ name: 'main', params: {}, query: {} })
  routeState.route = route
  return { useRoute: () => route, useRouter: () => mocks.router }
})
vi.mock('@/composables/useAppSettings.js', async () => {
  const { ref, readonly } = await import('vue')
  mocks.appSettings.settings = ref({
    theme: 'rose-pine-dawn',
    language: 'zh-CN',
    models: [{
      id: 'default', name: '', baseUrl: '', apiKey: '', model: '', contextWindowTokens: 131072,
      reasoningEffort: 'none', imageInput: true, toolCalls: true,
    }],
    features: {
      explain: 'default', question: 'default', compaction: 'default',
      memoryExtract: 'default', memoryConsolidate: 'default', translate: 'default',
    },
    capabilities: { contextCompaction: true, memory: true, personalization: true },
  })
  mocks.appSettings.loadError = ref('')
  mocks.appSettings.loading = ref(false)
  return {
    useAppSettings: () => ({
      settings: readonly(mocks.appSettings.settings),
      loadError: readonly(mocks.appSettings.loadError),
      loading: readonly(mocks.appSettings.loading),
    }),
    ensureAppSettings: vi.fn(async () => mocks.appSettings.settings.value),
    saveAppSettings: vi.fn(async () => ({ ok: true })),
  }
})

const coordinatorState = vi.hoisted(() => {
  const state = {
    snapshot: {
      sessions: [
        { id: 1, title: '甲', customTitle: '', createdAt: 1, updatedAt: 2 },
        { id: 2, title: '乙', customTitle: '', createdAt: 1, updatedAt: 2 },
      ],
      activeSessionId: 1,
      sidebarPinned: false,
      explanationPanel: { collapsed: false, width: 380 },
      chatPanel: { collapsed: false, width: 400 },
      busy: false,
      ready: true,
      error: '',
    },
    listeners: new Set(),
  }
  const coordinator = {
    getSnapshot: () => state.snapshot,
    subscribe: (fn) => {
      state.listeners.add(fn)
      return () => state.listeners.delete(fn)
    },
    restore: vi.fn(),
    open: vi.fn(),
    rename: vi.fn(async () => {}),
    remove: vi.fn(async () => false),
    setPinned: vi.fn(),
    setExplanationPanel: vi.fn(),
    setChatPanel: vi.fn(),
    close: vi.fn(),
  }
  return {
    coordinator,
    state,
    setSnapshot(patch) {
      state.snapshot = { ...state.snapshot, ...patch }
      for (const fn of state.listeners) fn()
    },
  }
})
vi.mock('@/lib/pdf/session.js', () => ({
  createSessionCoordinator: () => coordinatorState.coordinator,
}))

import { locale } from '@/i18n/Index.js'
import SideBar from '@/components/MainPage-components/SideBar.vue'
import SessionList from '@/components/MainPage-components/SessionList.vue'
import UserSettingsModal from '@/components/MainPage-components/UserSettingsModal.vue'
import MainPage from '@/page/MainPage.vue'

const coordinator = coordinatorState.coordinator

function resetCoordinatorSnapshot() {
  coordinatorState.state.snapshot = {
    sessions: [
      { id: 1, title: '甲', customTitle: '', createdAt: 1, updatedAt: 2 },
      { id: 2, title: '乙', customTitle: '', createdAt: 1, updatedAt: 2 },
    ],
    activeSessionId: 1,
    sidebarPinned: false,
    explanationPanel: { collapsed: false, width: 380 },
    chatPanel: { collapsed: false, width: 400 },
    busy: false,
    ready: true,
    error: '',
  }
}

beforeEach(() => {
  locale.value = 'zh-CN'
  mocks.message.error.mockClear()
  mocks.message.success.mockClear()
  mocks.message.warning.mockClear()
  mocks.router.push.mockReset()
  mocks.router.replace.mockReset()
  for (const key of ['restore', 'rename', 'remove', 'setPinned', 'setExplanationPanel', 'setChatPanel', 'close']) {
    coordinator[key].mockClear()
  }
  coordinator.open.mockReset()
  coordinator.open.mockResolvedValue(true)
  coordinator.rename.mockResolvedValue(undefined)
  coordinator.remove.mockResolvedValue(false)
  coordinatorState.state.listeners.clear()
  resetCoordinatorSnapshot()
  routeState.route.name = 'main'
  routeState.route.params = {}
  mocks.appSettings.loadError.value = ''
  mocks.appSettings.loading.value = false
})

afterEach(() => { document.body.innerHTML = '' })

describe('SideBar', () => {
  const baseProps = () => ({
    pinned: false,
    hovered: false,
    sessions: coordinatorState.state.snapshot.sessions,
    activeSessionId: 1,
  })

  it('pins from the logo and collapses from the trailing button', async () => {
    const wrapper = mount(SideBar, { props: baseProps() })
    expect(wrapper.find('aside').attributes('aria-label')).toBe('会话导航')
    expect(wrapper.find('.logo-btn').attributes('aria-label')).toBe('固定侧边栏')
    expect(wrapper.find('.collapse-btn').attributes('aria-label')).toBe('收起侧边栏')

    await wrapper.find('.logo-btn').trigger('click')
    expect(wrapper.emitted('update:pinned').at(-1)).toEqual([true])

    await wrapper.setProps({ pinned: true })
    await wrapper.find('.collapse-btn').trigger('click')
    expect(wrapper.emitted('update:pinned').at(-1)).toEqual([false])
  })

  it('stays expanded while the session dropdown is open', async () => {
    const wrapper = mount(SideBar, { props: baseProps() })
    await wrapper.find('aside').trigger('mouseenter')
    expect(wrapper.emitted('update:hovered').at(-1)).toEqual([true])

    await wrapper.setProps({ hovered: true })
    expect(wrapper.find('aside').classes()).toContain('expanded')
    expect(wrapper.find('aside').classes()).toContain('floating')

    wrapper.vm.onSessionMenuChange(true)
    await wrapper.find('aside').trigger('mouseleave')
    expect(wrapper.emitted('update:hovered')).toHaveLength(1)

    wrapper.vm.onSessionMenuChange(false)
    expect(wrapper.emitted('update:hovered').at(-1)).toEqual([false])
  })

  it('expands on hover when pinned but never floats', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), pinned: true } })
    expect(wrapper.find('aside').classes()).toContain('expanded')
    expect(wrapper.find('aside').classes()).not.toContain('floating')
    await wrapper.find('.action-row').trigger('click')
    expect(wrapper.emitted('new-chat')).toHaveLength(1)
  })

  it('forwards new-session, search, settings, select, rename and delete', async () => {
    const wrapper = mount(SideBar, { props: baseProps() })
    await wrapper.findAll('.action-row')[0].trigger('click')
    await wrapper.find('[data-testid="sidebar-search"]').trigger('click')
    await wrapper.find('[data-testid="sidebar-settings"]').trigger('click')
    wrapper.findComponent(SessionList).vm.$emit('select', baseProps().sessions[0])
    wrapper.findComponent(SessionList).vm.$emit('rename', 1, '新名称')
    wrapper.findComponent(SessionList).vm.$emit('delete', 2)
    expect(wrapper.emitted('new-chat')).toHaveLength(1)
    expect(wrapper.emitted('search-chat')).toHaveLength(1)
    expect(wrapper.emitted('open-settings')).toHaveLength(1)
    expect(wrapper.emitted('select-session')[0]).toEqual([baseProps().sessions[0]])
    expect(wrapper.emitted('rename-session')[0]).toEqual([1, '新名称'])
    expect(wrapper.emitted('delete-session')[0]).toEqual([2])
  })

  it('shows a settings entry instead of an account footer', () => {
    const wrapper = mount(SideBar, { props: baseProps() })
    const settings = wrapper.find('[data-testid="sidebar-settings"]')
    expect(settings.attributes('aria-label')).toBe('设置')
    expect(settings.text()).toBe('设置')
    expect(wrapper.find('.user-footer').exists()).toBe(false)
  })

  it('disables the new-session and row actions while the coordinator is busy', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), disabled: true } })
    await wrapper.findAll('.action-row')[0].trigger('click')
    expect(wrapper.emitted('new-chat')).toBeUndefined()
    const list = wrapper.findComponent(SessionList)
    await list.findAll('.row')[0].trigger('click')
    expect(wrapper.emitted('select-session')).toBeUndefined()
    expect(list.find('.more-btn').attributes('disabled')).toBeDefined()
  })
})

describe('SessionList', () => {
  const sessions = () => coordinatorState.state.snapshot.sessions

  function mountList(extra = {}) {
    return mount(SessionList, {
      props: { sessions: sessions(), activeSessionId: 1, ...extra },
      attachTo: document.body,
    })
  }

  const menuLabels = () => [...document.querySelectorAll('.n-dropdown-option-body__label')]
  const optionTexts = () => menuLabels().map((label) => label.textContent.trim())
  const optionByText = (text) => menuLabels().find((label) => label.textContent.trim() === text)
  const moreButtons = (wrapper) => wrapper.findAll('.more-btn')
  const renameInput = (wrapper) => wrapper.find('input[aria-label="会话名称"]')

  async function openMenu(wrapper, index) {
    await moreButtons(wrapper)[index].trigger('click')
    await flushPromises()
  }

  async function clickOption(text) {
    const label = optionByText(text)
    expect(label, `menu option ${text}`).toBeTruthy()
    // naive-ui attaches the click handler on the option body
    label.closest('.n-dropdown-option-body').click()
    await flushPromises()
  }

  async function pick(wrapper, index, text) {
    await openMenu(wrapper, index)
    await clickOption(text)
  }

  it('selects a session by clicking its row', async () => {
    const wrapper = mountList()
    const rows = wrapper.findAll('.row')
    expect(rows).toHaveLength(2)
    expect(rows[0].classes()).toContain('active')

    await rows[1].trigger('click')
    expect(wrapper.emitted('select')).toEqual([[sessions()[1]]])
  })

  it('does not select while the list is disabled', async () => {
    const wrapper = mountList({ disabled: true })
    await wrapper.findAll('.row')[1].trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(moreButtons(wrapper)[0].attributes('disabled')).toBeDefined()
  })

  it('offers rename and the first delete step in the row menu', async () => {
    const wrapper = mountList()
    await openMenu(wrapper, 0)
    expect(wrapper.emitted('menu-change').at(-1)).toEqual([true])
    expect(optionTexts()).toEqual(['修改名称', '删除会话'])

    await clickOption('删除会话')
    expect(optionTexts()).toEqual(['修改名称', '确认删除'])
    expect(wrapper.emitted('delete')).toBeUndefined()
  })

  it('renames inline on Enter with the trimmed title', async () => {
    const wrapper = mountList()
    await pick(wrapper, 0, '修改名称')
    const input = renameInput(wrapper)
    expect(input.exists()).toBe(true)
    expect(input.element.value).toBe('甲')

    await input.setValue('  新名称  ')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.emitted('rename')).toEqual([[1, '新名称']])
    expect(renameInput(wrapper).exists()).toBe(false)
    expect(wrapper.emitted('menu-change').at(-1)).toEqual([false])
  })

  it('renames on blur but keeps the title when it did not change', async () => {
    const wrapper = mountList()
    await pick(wrapper, 0, '修改名称')
    await renameInput(wrapper).setValue('  乙  ')
    await renameInput(wrapper).trigger('blur')
    await flushPromises()
    expect(wrapper.emitted('rename')).toEqual([[1, '乙']])

    await pick(wrapper, 0, '修改名称')
    await renameInput(wrapper).setValue('甲')
    await renameInput(wrapper).trigger('blur')
    await flushPromises()
    expect(wrapper.emitted('rename')).toHaveLength(1)
  })

  it('cancels a rename on Escape and ignores an empty title', async () => {
    const wrapper = mountList()
    await pick(wrapper, 0, '修改名称')
    await renameInput(wrapper).setValue('未保存')
    await renameInput(wrapper).trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.emitted('rename')).toBeUndefined()
    expect(renameInput(wrapper).exists()).toBe(false)

    await pick(wrapper, 0, '修改名称')
    await renameInput(wrapper).setValue('   ')
    await renameInput(wrapper).trigger('blur')
    await flushPromises()
    expect(wrapper.emitted('rename')).toBeUndefined()
    expect(renameInput(wrapper).exists()).toBe(false)
  })

  it('deletes only after the second click in the same menu', async () => {
    const wrapper = mountList()
    await pick(wrapper, 0, '删除会话')
    // The first click only enters the confirmation step and keeps the menu open.
    expect(optionTexts()).toEqual(['修改名称', '确认删除'])

    await clickOption('确认删除')
    expect(wrapper.emitted('delete')).toEqual([[1]])
    expect(optionTexts()).toHaveLength(0)
    expect(wrapper.emitted('menu-change').at(-1)).toEqual([false])
  })

  it('resets the pending delete when the menu switches rows', async () => {
    const wrapper = mountList()
    await pick(wrapper, 0, '删除会话')
    expect(optionTexts()).toEqual(['修改名称', '确认删除'])

    await openMenu(wrapper, 1)
    expect(optionTexts()).toEqual(['修改名称', '删除会话'])
    expect(wrapper.emitted('delete')).toBeUndefined()
  })
})

describe('MainPage shell', () => {
  function mountMain() {
    return mount(MainPage, {
      attachTo: document.body,
      global: { stubs: { teleport: false } },
    })
  }

  it('reserves 64px collapsed and 240px pinned for the sidebar slot', async () => {
    const wrapper = mountMain()
    await flushPromises()
    const slot = wrapper.find('[data-testid="sidebar-slot"]')
    expect(slot.attributes('style')).toContain('width: 64px')

    coordinatorState.setSnapshot({ sidebarPinned: true })
    await nextTick()
    expect(wrapper.find('[data-testid="sidebar-slot"]').attributes('style')).toContain('width: 240px')

    await wrapper.find('.logo-btn').trigger('click')
    expect(coordinator.setPinned).toHaveBeenCalledWith(true)
    await wrapper.find('.collapse-btn').trigger('click')
    expect(coordinator.setPinned).toHaveBeenCalledWith(false)
    wrapper.unmount()
  })

  it('restores, opens the routed session and closes the coordinator', async () => {
    routeState.route.name = 'read'
    routeState.route.params = { sessionId: '2' }
    const wrapper = mountMain()
    await flushPromises()
    expect(coordinator.restore).toHaveBeenCalledTimes(1)
    expect(coordinator.open).toHaveBeenCalledWith('2')
    expect(mocks.router.replace).not.toHaveBeenCalled()
    wrapper.unmount()
    expect(coordinator.close).toHaveBeenCalledTimes(1)
  })

  it('returns to the default page when the routed session cannot be opened', async () => {
    coordinator.open.mockResolvedValue(false)
    routeState.route.name = 'read'
    routeState.route.params = { sessionId: '404' }
    const wrapper = mountMain()
    await flushPromises()
    expect(coordinator.open).toHaveBeenCalledWith('404')
    expect(mocks.message.error).toHaveBeenCalled()
    expect(mocks.router.replace).toHaveBeenCalledWith('/')
    wrapper.unmount()
  })

  it('routes new-session back to / and a session row to /read/<id>', async () => {
    routeState.route.name = 'read'
    routeState.route.params = { sessionId: '1' }
    const wrapper = mountMain()
    await flushPromises()

    await wrapper.findAll('.action-row')[0].trigger('click')
    expect(mocks.router.push).toHaveBeenCalledWith('/')

    mocks.router.push.mockClear()
    await wrapper.findAll('[data-testid="session-row"]')[1].trigger('click')
    await flushPromises()
    expect(mocks.router.push).toHaveBeenCalledWith('/read/2')
    wrapper.unmount()
  })

  it('renames and deletes sessions through the sidebar menus', async () => {
    const wrapper = mountMain()
    await flushPromises()

    const more = () => document.querySelectorAll('.more-btn')
    const optionByText = (text) => [...document.querySelectorAll('.n-dropdown-option-body__label')]
      .find((label) => label.textContent.trim() === text)
    const clickOption = async (text) => {
      const label = optionByText(text)
      expect(label, `menu option ${text}`).toBeTruthy()
      label.closest('.n-dropdown-option-body').click()
      await flushPromises()
    }

    await more()[0].click()
    await flushPromises()
    await clickOption('修改名称')
    const input = document.querySelector('input[aria-label="会话名称"]')
    expect(input).not.toBeNull()
    input.value = '改名'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(coordinator.rename).toHaveBeenCalledWith(1, '改名')

    coordinator.remove.mockResolvedValue(true)
    await more()[0].click()
    await flushPromises()
    await clickOption('删除会话')
    await clickOption('确认删除')
    expect(coordinator.remove).toHaveBeenCalledWith(1)
    expect(mocks.router.replace).toHaveBeenCalledWith('/')
    wrapper.unmount()
  })

  it('opens the settings modal from the sidebar footer entry', async () => {
    const wrapper = mountMain()
    await flushPromises()
    expect(wrapper.findComponent(UserSettingsModal).props('show')).toBe(false)

    await wrapper.find('[data-testid="sidebar-settings"]').trigger('click')
    await nextTick()
    expect(wrapper.findComponent(UserSettingsModal).props('show')).toBe(true)
    wrapper.unmount()
  })

  it('renders the unavailable state when the settings load failed', async () => {
    mocks.appSettings.loadError.value = '无法连接本地服务'
    const wrapper = mountMain()
    await flushPromises()
    expect(wrapper.text()).toContain('暂时无法打开DeckRush')
    expect(wrapper.text()).toContain('无法连接本地服务。请稍后刷新页面重试。')
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="sidebar-slot"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
