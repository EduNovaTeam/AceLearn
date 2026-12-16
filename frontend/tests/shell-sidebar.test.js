import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { effectScope, nextTick } from 'vue'

enableAutoUnmount(afterEach)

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

const SESSIONS = [
  { id: 1, title: '甲.pdf', customTitle: false, createdAt: 1, updatedAt: 2, fileType: 'pdf', used: true },
  { id: 2, title: '乙.pptx', customTitle: false, createdAt: 1, updatedAt: 2, fileType: 'pptx', used: false },
]

const coordinatorState = vi.hoisted(() => {
  const state = {
    snapshot: {
      sessions: [
        { id: 1, title: '甲.pdf', customTitle: false, createdAt: 1, updatedAt: 2, fileType: 'pdf', used: true },
        { id: 2, title: '乙.pptx', customTitle: false, createdAt: 1, updatedAt: 2, fileType: 'pptx', used: false },
      ],
      activeSessionId: 1,
      sidebarPinned: false,
      sidebarPosition: 'left',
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
    remove: vi.fn(async () => false),
    reorder: vi.fn(async () => []),
    setPinned: vi.fn(),
    setSidebarPosition: vi.fn(),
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
import { useWindowChannel } from '@/composables/useAppWindows.js'
import MainPage from '@/page/MainPage.vue'

const coordinator = coordinatorState.coordinator
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function resetCoordinatorSnapshot() {
  coordinatorState.state.snapshot = {
    sessions: SESSIONS.map((session) => ({ ...session })),
    activeSessionId: 1,
    sidebarPinned: false,
    sidebarPosition: 'left',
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
  for (const key of [
    'restore', 'remove', 'reorder', 'setPinned', 'setSidebarPosition',
    'setExplanationPanel', 'setChatPanel', 'close',
  ]) {
    coordinator[key].mockClear()
  }
  coordinator.open.mockReset()
  coordinator.open.mockResolvedValue(true)
  coordinator.remove.mockResolvedValue(false)
  coordinator.reorder.mockResolvedValue([])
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
    sessions: SESSIONS,
    activeSessionId: 1,
  })

  it('stays out of the layout until pinned and expands as an overlay', async () => {
    const wrapper = mount(SideBar, { props: baseProps() })
    const aside = wrapper.find('aside')
    expect(aside.attributes('data-testid')).toBe('app-sidebar')
    expect(aside.attributes('aria-label')).toBe('会话导航')
    expect(aside.classes()).toContain('left')
    expect(aside.classes()).toContain('floating')
    expect(aside.classes()).toContain('hidden')
    expect(aside.attributes('aria-hidden')).toBe('true')
    expect(aside.attributes('inert')).toBeDefined()

    await aside.trigger('mouseenter')
    expect(wrapper.emitted('update:hovered').at(-1)).toEqual([true])

    await wrapper.setProps({ hovered: true })
    expect(aside.classes()).not.toContain('hidden')
    expect(aside.classes()).toContain('floating')
    expect(aside.attributes('inert')).toBeUndefined()

    await wrapper.setProps({ pinned: true, hovered: false })
    expect(aside.classes()).toContain('pinned')
    expect(aside.classes()).not.toContain('floating')
    expect(aside.classes()).not.toContain('hidden')
    expect(aside.attributes('inert')).toBeUndefined()
  })

  it('closes shortly after the pointer leaves and never collapses the slot itself', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), hovered: true } })
    await wrapper.find('aside').trigger('mouseleave')
    expect(wrapper.emitted('update:hovered')).toBeUndefined()

    await sleep(260)
    expect(wrapper.emitted('update:hovered').at(-1)).toEqual([false])
  })

  it('closes when the pointer leaves an overlay opened from the edge hotzone', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), hovered: true } })
    const aside = wrapper.find('aside').element
    aside.getBoundingClientRect = () => ({
      left: 0, right: 240, top: 0, bottom: 600, width: 240, height: 600, x: 0, y: 0, toJSON() {},
    })

    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: 10 }))
    await sleep(260)
    expect(wrapper.emitted('update:hovered')).toBeUndefined()

    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 600, clientY: 400 }))
    await sleep(260)
    expect(wrapper.emitted('update:hovered').at(-1)).toEqual([false])
  })

  it.each(['left', 'top'])('hides the %s overlay from the last exit even while the pointer keeps moving outside', (position) => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(SideBar, { props: { ...baseProps(), hovered: true, position } })
      wrapper.get('aside').element.getBoundingClientRect = () => position === 'top'
        ? new DOMRect(0, 0, 1000, 52) : new DOMRect(0, 0, 240, 600)
      const move = (x, y) => window.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y }))
      move(400, 200)
      vi.advanceTimersByTime(100)
      move(10, 10)
      vi.advanceTimersByTime(120)
      expect(wrapper.emitted('update:hovered')).toBeUndefined()
      move(450, 250)
      vi.advanceTimersByTime(100)
      move(500, 300)
      vi.advanceTimersByTime(79)
      move(550, 350)
      expect(wrapper.emitted('update:hovered')).toBeUndefined()
      vi.advanceTimersByTime(1)
      expect(wrapper.emitted('update:hovered')).toEqual([[false]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the hotzone open while the panel is still outside the viewport during its animation', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), hovered: true, position: 'top' } })
    wrapper.find('aside').element.getBoundingClientRect = () => ({
      left: 0, right: 1000, top: -52, bottom: 0, width: 1000, height: 52, x: 0, y: -52, toJSON() {},
    })
    const edge = document.createElement('div')
    edge.className = 'navigation-edge top'
    document.body.append(edge)
    edge.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 500, clientY: 1 }))
    await sleep(260)
    expect(wrapper.emitted('update:hovered')).toBeUndefined()
  })

  it('holds open while a tab is being dragged', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), hovered: true } })
    const list = wrapper.findComponent(SessionList)

    await wrapper.find('aside').trigger('mouseleave')
    list.vm.$emit('drag-change', true)
    await sleep(260)
    expect(wrapper.emitted('update:hovered')).toBeUndefined()

    list.vm.$emit('drag-change', false)
    await sleep(260)
    expect(wrapper.emitted('update:hovered').at(-1)).toEqual([false])
  })

  it('holds open while a close is waiting for its second click', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), hovered: true } })
    const list = wrapper.findComponent(SessionList)

    await wrapper.find('aside').trigger('mouseleave')
    list.vm.$emit('confirm-change', true)
    await sleep(260)
    expect(wrapper.emitted('update:hovered')).toBeUndefined()

    list.vm.$emit('confirm-change', false)
    await sleep(260)
    expect(wrapper.emitted('update:hovered').at(-1)).toEqual([false])
  })

  it('opens on focus and closes after focus leaves', async () => {
    const wrapper = mount(SideBar, { props: baseProps() })
    const aside = wrapper.find('aside')
    await aside.trigger('focusin')
    expect(wrapper.emitted('update:hovered').at(-1)).toEqual([true])

    await aside.trigger('focusout', { relatedTarget: null })
    await sleep(260)
    expect(wrapper.emitted('update:hovered').at(-1)).toEqual([false])
  })

  it.each([
    { position: 'left', pinned: true }, { position: 'left', pinned: false },
    { position: 'top', pinned: true }, { position: 'top', pinned: false },
  ])('has no pin or hide button in $position with pinned=$pinned', ({ position, pinned }) => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), position, pinned, hovered: !pinned } })
    expect(wrapper.find('[data-testid="sidebar-autohide"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="sidebar-settings"]').exists()).toBe(true)
  })

  it('forwards new-chat, search, settings, select, delete and reorder', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), pinned: true } })
    await wrapper.find('[data-testid="sidebar-new-chat"]').trigger('click')
    await wrapper.find('[data-testid="sidebar-search"]').trigger('click')
    await wrapper.find('[data-testid="sidebar-settings"]').trigger('click')

    const list = wrapper.findComponent(SessionList)
    list.vm.$emit('select', SESSIONS[0])
    list.vm.$emit('delete', 2)
    list.vm.$emit('reorder', [2, 1])

    expect(wrapper.emitted('new-chat')).toHaveLength(1)
    expect(wrapper.emitted('search-chat')).toHaveLength(1)
    expect(wrapper.emitted('open-settings')).toHaveLength(1)
    expect(wrapper.emitted('select-session')[0]).toEqual([SESSIONS[0]])
    expect(wrapper.emitted('delete-session')[0]).toEqual([2])
    expect(wrapper.emitted('reorder')[0]).toEqual([[2, 1]])
    expect(wrapper.emitted('rename-session')).toBeUndefined()
    expect(wrapper.find('.more-btn').exists()).toBe(false)
  })

  it('lays the top position out as one compact bar with settings last', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), pinned: true, position: 'top' } })
    const aside = wrapper.find('aside')
    expect(aside.attributes('data-position')).toBe('top')
    expect(aside.classes()).toContain('top')
    expect(aside.classes()).not.toContain('left')
    expect(wrapper.find('.brand-logo').exists()).toBe(true)
    expect(wrapper.find('.brand-name').exists()).toBe(false)
    expect(wrapper.find('[data-testid="sidebar-autohide"]').exists()).toBe(false)

    const settings = wrapper.find('[data-testid="sidebar-settings"]')
    expect(settings.element.closest('.trailing')).not.toBeNull()
    const newChat = wrapper.find('[data-testid="sidebar-new-chat"]')
    const search = wrapper.find('[data-testid="sidebar-search"]')
    // The parent's Ctrl+B focuses the first enabled button: it must be new-session.
    expect(wrapper.findAll('button')[0].attributes('data-testid')).toBe('sidebar-new-chat')
    expect(newChat.element.compareDocumentPosition(search.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(newChat.element.compareDocumentPosition(wrapper.find('.sessions').element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows the empty hint and disables new-chat while busy', async () => {
    const wrapper = mount(SideBar, { props: { ...baseProps(), disabled: true, sessions: [] } })
    await wrapper.find('[data-testid="sidebar-new-chat"]').trigger('click')
    expect(wrapper.emitted('new-chat')).toBeUndefined()
    expect(wrapper.text()).toContain('暂无会话')
  })
})

describe('SessionList', () => {
  const sessions = () => SESSIONS.map((session) => ({ ...session }))

  function mountList(extra = {}) {
    return mount(SessionList, {
      props: { sessions: sessions(), activeSessionId: 1, ...extra },
      attachTo: document.body,
    })
  }

  const mainButtons = (wrapper) => wrapper.findAll('.session-tab-main')
  const closeButtons = (wrapper) => wrapper.findAll('.session-close')

  it('renders one tab per courseware with its format icon and title', () => {
    const wrapper = mountList()
    const tabs = wrapper.findAll('.session-tab')
    expect(tabs).toHaveLength(2)
    expect(tabs[0].classes()).toContain('active')
    expect(tabs[0].find('.session-kind').exists()).toBe(true)
    expect(tabs[0].text()).toContain('甲.pdf')
    expect(tabs[1].text()).toContain('乙.pptx')
    expect(mainButtons(wrapper)[0].attributes('aria-selected')).toBe('true')
    expect(mainButtons(wrapper)[1].attributes('aria-selected')).toBe('false')
    expect(wrapper.find('.more-btn').exists()).toBe(false)
  })

  it('selects a session from its tab', async () => {
    const wrapper = mountList()
    await mainButtons(wrapper)[1].trigger('click')
    expect(wrapper.emitted('select')).toEqual([[SESSIONS[1]]])
  })

  it('does not select or close while disabled', async () => {
    const wrapper = mountList({ disabled: true })
    await mainButtons(wrapper)[1].trigger('click')
    await closeButtons(wrapper)[1].trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(wrapper.emitted('delete')).toBeUndefined()
    expect(closeButtons(wrapper)[0].attributes('disabled')).toBeDefined()
  })

  it('closes a session without messages in one click, even the last one', async () => {
    const wrapper = mountList({ sessions: [SESSIONS[1]], activeSessionId: 2 })
    await closeButtons(wrapper)[0].trigger('click')
    expect(wrapper.emitted('delete')).toEqual([[2]])
    expect(wrapper.emitted('confirm-change')).toBeUndefined()
  })

  it('turns × into a trash can and deletes only on the second click', async () => {
    const wrapper = mountList()
    await closeButtons(wrapper)[0].trigger('click')
    expect(wrapper.findAll('.session-tab')[0].classes()).toContain('confirming')
    expect(wrapper.emitted('confirm-change').at(-1)).toEqual([true])
    expect(wrapper.emitted('delete')).toBeUndefined()

    await closeButtons(wrapper)[0].trigger('click')
    expect(wrapper.emitted('delete')).toEqual([[1]])
    expect(wrapper.emitted('confirm-change').at(-1)).toEqual([false])
    expect(wrapper.findAll('.session-tab')[0].classes()).not.toContain('confirming')
  })

  it('cancels the confirming step on mouseleave and on blur', async () => {
    const wrapper = mountList()
    await closeButtons(wrapper)[0].trigger('click')
    await wrapper.findAll('.session-tab')[0].trigger('mouseleave')
    expect(wrapper.findAll('.session-tab')[0].classes()).not.toContain('confirming')
    expect(wrapper.emitted('confirm-change').at(-1)).toEqual([false])

    await closeButtons(wrapper)[0].trigger('click')
    expect(wrapper.findAll('.session-tab')[0].classes()).toContain('confirming')
    await closeButtons(wrapper)[0].trigger('blur')
    expect(wrapper.findAll('.session-tab')[0].classes()).not.toContain('confirming')
    expect(wrapper.emitted('delete')).toBeUndefined()
  })

  it.each(['left', 'top'])('uses the same insertion slot for preview and drop in the %s bar', async position => {
    const wrapper = mountList({ position, sessions: [...sessions(), { id: 3, title: 'C' }] })
    const tabs = wrapper.findAll('.session-tab')
    wrapper.element.getBoundingClientRect = () => new DOMRect(0, 0, 300, 300)
    tabs.forEach((tab, index) => {
      tab.element.getBoundingClientRect = () => new DOMRect(index * 100, index * 100, 98, 98)
    })
    const point = n => ({ pointerId: 1, button: 0, clientX: position === 'top' ? n : 50, clientY: position === 'left' ? n : 50 })
    const first = mainButtons(wrapper)[0]
    await first.trigger('pointerdown', point(50))
    await first.trigger('pointermove', point(220))
    expect(wrapper.emitted('drag-change').at(-1)).toEqual([true])
    expect(tabs[1].classes()).toContain('displaced')
    expect(tabs[2].classes()).not.toContain('displaced')
    await first.trigger('pointermove', point(260))
    expect(tabs[2].classes()).toContain('displaced')
    await first.trigger('pointerup', point(220))
    expect(wrapper.emitted('reorder')).toEqual([[[2, 1, 3]]])
    expect(wrapper.emitted('drag-change').at(-1)).toEqual([false])
    await wrapper.setProps({ disabled: true })
    await wrapper.setProps({ disabled: false })
    expect(mainButtons(wrapper)[0].text()).toContain('甲.pdf')
  })

  it('moves focus with arrows and reorders with Alt+arrows', async () => {
    const wrapper = mountList()
    const first = mainButtons(wrapper)[0]
    first.element.focus()
    expect(document.activeElement).toBe(first.element)

    await first.trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(mainButtons(wrapper)[1].element)

    await mainButtons(wrapper)[1].trigger('keydown', { key: 'ArrowUp', altKey: true })
    expect(wrapper.emitted('reorder')[0]).toEqual([[2, 1]])
  })

  it('uses a horizontal tablist in the top position', async () => {
    const wrapper = mountList({ position: 'top' })
    const list = wrapper.find('[role="tablist"]')
    expect(list.classes()).toContain('position-top')
    expect(list.attributes('aria-orientation')).toBe('horizontal')
    expect(mainButtons(wrapper)[0].attributes('tabindex')).toBe('0')
    expect(mainButtons(wrapper)[1].attributes('tabindex')).toBe('-1')

    mainButtons(wrapper)[0].element.focus()
    await mainButtons(wrapper)[0].trigger('keydown', { key: 'ArrowRight' })
    expect(document.activeElement).toBe(mainButtons(wrapper)[1].element)
  })

  it('keeps an activated tab keyboard reachable when nothing is open', () => {
    const wrapper = mountList({ activeSessionId: null })
    expect(mainButtons(wrapper)[0].attributes('tabindex')).toBe('0')
    expect(mainButtons(wrapper)[1].attributes('tabindex')).toBe('-1')
  })
})

describe('MainPage shell', () => {
  function mountMain() {
    return mount(MainPage, {
      attachTo: document.body,
      global: { stubs: { teleport: false } },
    })
  }

  it('gives the sidebar no slot until pinned and follows the position setting', async () => {
    const wrapper = mountMain()
    await flushPromises()
    const sidebar = () => wrapper.findComponent(SideBar)
    expect(sidebar().props('pinned')).toBe(false)
    expect(sidebar().props('position')).toBe('left')
    expect(wrapper.find('[data-testid="sidebar-slot"]').attributes('style')).toContain('width: 0px')

    coordinatorState.setSnapshot({ sidebarPinned: true })
    await nextTick()
    expect(sidebar().props('pinned')).toBe(true)
    expect(wrapper.find('[data-testid="sidebar-slot"]').attributes('style')).toContain('width: 240px')

    const scope = effectScope()
    try {
      const post = scope.run(() => useWindowChannel(() => {}))
      post({ type: 'pin', value: false })
      await vi.waitFor(() => expect(coordinator.setPinned).toHaveBeenCalledWith(false))
    } finally {
      scope.stop()
    }

    coordinatorState.setSnapshot({ sidebarPosition: 'top' })
    await nextTick()
    expect(sidebar().props('position')).toBe('top')
    expect(wrapper.find('[data-testid="sidebar-slot"]').attributes('style')).toContain('52px')
    wrapper.unmount()
  })

  it('never changes the saved pin mode with Ctrl+B, only transiently reveals an auto-hidden bar', async () => {
    coordinatorState.setSnapshot({ sidebarPinned: true })
    const wrapper = mountMain()
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }))
    await flushPromises()
    expect(coordinator.setPinned).not.toHaveBeenCalled()
    expect(wrapper.findComponent(SideBar).props('pinned')).toBe(true)

    coordinatorState.setSnapshot({ sidebarPinned: false })
    await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }))
    await flushPromises()
    expect(wrapper.findComponent(SideBar).props('hovered')).toBe(true)
    expect(coordinatorState.state.snapshot.sidebarPinned).toBe(false)
    expect(coordinator.setPinned).not.toHaveBeenCalled()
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

  it('opens the active session when the routed one cannot be opened', async () => {
    coordinator.open.mockResolvedValue(false)
    routeState.route.name = 'read'
    routeState.route.params = { sessionId: '404' }
    const wrapper = mountMain()
    await flushPromises()
    expect(coordinator.open).toHaveBeenCalledWith('404')
    expect(mocks.message.error).toHaveBeenCalled()
    expect(mocks.router.replace).toHaveBeenCalledWith('/read/1')
    wrapper.unmount()
  })

  it('routes new-session back to / and a courseware tab to /read/<id>', async () => {
    routeState.route.name = 'read'
    routeState.route.params = { sessionId: '1' }
    const wrapper = mountMain()
    await flushPromises()

    await wrapper.find('[data-testid="sidebar-new-chat"]').trigger('click')
    expect(mocks.router.push).toHaveBeenCalledWith('/')

    mocks.router.push.mockClear()
    await wrapper.findAll('.session-tab-main')[1].trigger('click')
    await flushPromises()
    expect(mocks.router.push).toHaveBeenCalledWith('/read/2')
    wrapper.unmount()
  })

  it('closes a session through the tabs after the confirming click and opens the neighbour', async () => {
    const wrapper = mountMain()
    await flushPromises()

    coordinator.remove.mockResolvedValue(true)
    await wrapper.findAll('[data-testid="session-close"]')[0].trigger('click')
    expect(coordinator.remove).not.toHaveBeenCalled()
    await wrapper.findAll('[data-testid="session-close"]')[0].trigger('click')
    await flushPromises()
    expect(coordinator.remove).toHaveBeenCalledWith(1)
    expect(mocks.router.replace).toHaveBeenCalledWith('/read/2')
    wrapper.unmount()
  })

  it('persists a tab reorder through the coordinator', async () => {
    const wrapper = mountMain()
    await flushPromises()
    wrapper.findComponent(SessionList).vm.$emit('reorder', [2, 1])
    await flushPromises()
    expect(coordinator.reorder).toHaveBeenCalledWith([2, 1])
    wrapper.unmount()
  })

  it('opens settings in a separate window without changing the active session', async () => {
    const openSettings = vi.fn()
    const wrapper = mountMain()
    await flushPromises()
    window.deckrush = { openSettings }
    try {
      coordinator.open.mockClear()
      await wrapper.get('[data-testid="sidebar-settings"]').trigger('click')
      expect(openSettings).toHaveBeenCalledOnce()
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
      expect(coordinator.open).not.toHaveBeenCalled()
      expect(coordinator.close).not.toHaveBeenCalled()
    } finally {
      delete window.deckrush
    }
  })

  it('renders the unavailable state when the settings load failed', async () => {
    mocks.appSettings.loadError.value = '无法连接本地服务'
    const wrapper = mountMain()
    await flushPromises()
    expect(wrapper.text()).toContain('暂时无法打开AceLearn')
    expect(wrapper.text()).toContain('无法连接本地服务。请稍后刷新页面重试。')
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="sidebar-slot"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
