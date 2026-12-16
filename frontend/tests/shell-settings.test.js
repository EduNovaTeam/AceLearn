import { chatSettings } from '@/lib/learning/chat-settings.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { NInputNumber, NSelect, NSwitch } from 'naive-ui'

const mocks = vi.hoisted(() => {
  const message = { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }
  return {
    message,
    save: vi.fn(),
    state: { settings: null, loadError: null, loading: null },
    profile: vi.fn(),
    deleteChunk: vi.fn(),
    updateSlot: vi.fn(),
    restoreSlot: vi.fn(),
    slotEvidence: vi.fn(),
    deleteEvidence: vi.fn(),
  }
})

vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useMessage: () => mocks.message }
})
vi.mock('@/api/Index.js', () => ({
  apiGetProfile: mocks.profile,
  apiDeleteMemoryChunk: mocks.deleteChunk,
  apiUpdateProfileSlot: mocks.updateSlot,
  apiRestoreProfileSlotValue: mocks.restoreSlot,
  apiGetProfileSlotEvidence: mocks.slotEvidence,
  apiDeleteProfileSlotEvidence: mocks.deleteEvidence,
}))
vi.mock('@/composables/useAppSettings.js', async () => {
  const { ref, readonly } = await import('vue')
  mocks.state.settings = ref(null)
  mocks.state.loadError = ref('')
  mocks.state.loading = ref(false)
  mocks.state.saving = ref(false)
  return {
    useAppSettings: () => ({
      settings: readonly(mocks.state.settings),
      loadError: readonly(mocks.state.loadError),
      loading: readonly(mocks.state.loading),
      saving: readonly(mocks.state.saving),
    }),
    ensureAppSettings: async () => mocks.state.settings.value,
    saveAppSettings: (...args) => mocks.save(...args),
  }
})

import { languagePreference, locale, setLanguagePreference } from '@/i18n/Index.js'
import { applyTheme, useThemeRuntime } from '@/theme/ThemeRuntime.js'
import SettingsPage from '@/page/SettingsPage.vue'
import ThemePicker from '@/components/MainPage-components/ThemePicker.vue'

enableAutoUnmount(afterEach)

const DEFAULT_ROW = {
  id: 'default',
  name: '',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-default-secret',
  model: 'deepseek-chat',
  contextWindowTokens: 131072,
  reasoningEffort: 'none',
  imageInput: true,
  toolCalls: true,
}
const FAST_ROW = {
  id: 'm2',
  name: '快速模型',
  baseUrl: 'https://fast.example.com/v1',
  apiKey: 'sk-fast-secret',
  model: 'qwen-fast',
  contextWindowTokens: 32768,
  reasoningEffort: 'low',
  imageInput: false,
  toolCalls: true,
}

function makeSettings(overrides = {}) {
  return {
    theme: 'rose-pine-dawn',
    language: 'zh-CN',
    models: [JSON.parse(JSON.stringify(DEFAULT_ROW)), JSON.parse(JSON.stringify(FAST_ROW))],
    features: {
      explain: 'default', question: 'm2', compaction: 'default',
      memoryExtract: 'default', memoryConsolidate: 'm2', translate: 'default',
    },
    capabilities: { contextCompaction: true, memory: true, personalization: true },
    chat: { pagesBefore: 5, pagesAfter: 5, maxScreenshots: 3, maxQuotes: 4 },
    search: { enabled: false, order: ['bocha', 'tavily', 'brave', 'exa', 'deepseek'], maxResults: 5, keys: { bocha: '', tavily: '', brave: '', exa: '', deepseek: '' } },
    ...overrides,
  }
}

/** Mirror the server merge: whole model list replacement + feature fallback for removed rows. */
function applyPatch(base, patch) {
  const next = JSON.parse(JSON.stringify(base))
  if (patch.theme) next.theme = patch.theme
  if (patch.language) next.language = patch.language
  if (patch.models) {
    next.models = JSON.parse(JSON.stringify(patch.models))
    for (const key of Object.keys(next.features)) {
      if (!next.models.some(row => row.id === next.features[key])) next.features[key] = 'default'
    }
  }
  if (patch.features) Object.assign(next.features, patch.features)
  if (patch.capabilities) Object.assign(next.capabilities, patch.capabilities)
  if (patch.chat) next.chat = chatSettings({ chat: { ...next.chat, ...patch.chat } })
  if (patch.reading) Object.assign(next.reading, patch.reading)
  if (patch.search) {
    const { keys, ...rest } = patch.search
    Object.assign(next.search, rest)
    if (keys) Object.assign(next.search.keys, keys)
  }
  return next
}


const SLOTS = [
  {
    slot_key: 'goal.learning', family: 'goal', family_label: '目标与期限', label: '学习目标',
    fact_id: 'f1', value: '准备期末', fact_type: 'learning_goal', status: 'active',
    confidence: 0.8, effective_confidence: 0.75, evidence_count: 2, managed_by: 'agent',
    updated_at: '2026-11-20T10:00:00Z', superseded: [],
  },
  {
    slot_key: 'language.preference', family: 'language', family_label: '语言', label: '语言偏好',
    fact_id: 'f2', value: '中文讲解', fact_type: 'language_preference', status: 'outdated',
    confidence: 0.5, effective_confidence: 0.5, evidence_count: 0, managed_by: 'pipeline',
    updated_at: '2026-11-19T10:00:00Z', superseded: [{ content: '英文讲解', at: '2026-11-01T00:00:00Z' }],
  },
]
const CHUNKS = [
  { id: 'c1', chunk_type: 'harness_memory', summary: '用户喜欢例子', updated_at: '2026-11-20T09:00:00Z' },
]

const HISTORY_ITEM = {
  ref: 'superseded:0', kind: 'superseded', kind_label: '被替换的历史值', title: '历史值',
  content: '旧目标', occurred_at: '2026-11-01T00:00:00Z',
}

function historyPayload(content) {
  return { ok: true, evidence: { evidence_version: 'revised', evidence: [{ ...HISTORY_ITEM, content }] } }
}

function profilePayload(slots = SLOTS, chunks = CHUNKS) {
  return {
    ok: true,
    profile: {
      profile_slots: slots.map(slot => ({ ...slot })),
      profile_slot_families: [{ family: 'goal', label: '目标与期限' }, { family: 'language', label: '语言' }],
      memory_chunks: chunks.map(chunk => ({ ...chunk })),
    },
  }
}

function mountSettings(settings = makeSettings()) {
  mocks.state.settings.value = settings
  return mount(SettingsPage, {
    global: { stubs: { teleport: true } },
  })
}


async function openMemoryTab(wrapper) {
  await wrapper.find('[data-testid="settings-tab-memory"]').trigger('click')
  await flushPromises()
}

async function openModelTab(wrapper) {
  await wrapper.findAll('.settings-tag')[2].trigger('click')
  await nextTick()
}

function modelPayload(callIndex = -1) {
  return mocks.save.mock.calls.at(callIndex)[0].models
}

beforeEach(() => {
  locale.value = 'zh-CN'
  setLanguagePreference('zh-CN')
  languagePreference.value = 'zh-CN'
  applyTheme('rose-pine-dawn')
  mocks.save.mockReset()
  mocks.save.mockImplementation(async (patch) => {
    const stored = applyPatch(mocks.state.settings.value, patch)
    mocks.state.settings.value = stored
    return { ok: true, settings: stored }
  })
  mocks.message.error.mockClear()
  mocks.message.success.mockClear()
  mocks.profile.mockReset()
  mocks.deleteChunk.mockReset()
  mocks.updateSlot.mockReset()
  mocks.restoreSlot.mockReset()
  mocks.slotEvidence.mockReset()
  mocks.deleteEvidence.mockReset()
  mocks.profile.mockResolvedValue(profilePayload())
  mocks.deleteChunk.mockResolvedValue({ ok: true, chunk: { id: 'c1' } })
  mocks.updateSlot.mockResolvedValue({ ok: true, slot: { id: 'f1', status: 'outdated', content: '准备期末' } })
  mocks.restoreSlot.mockResolvedValue({ ok: true, slot: { id: 'f1', status: 'active', content: '旧目标' } })
  mocks.slotEvidence.mockResolvedValue({
    ok: true,
    evidence: {
      evidence_version: 'original',
      evidence: [
        HISTORY_ITEM,
        {
          ref: 'memory_output:o1', kind: 'memory_output', kind_label: '会话记忆摘要', title: '会话 3',
          content: '', occurred_at: '2026-11-02T00:00:00Z',
        },
      ],
    },
  })
  mocks.deleteEvidence.mockResolvedValue({ ok: true, removed: { evidence_count: 1 } })
})

describe('SettingsPage', () => {
  it('renders the settings window with 跟随系统 for auto, and saves the language through /api/settings', async () => {
    const wrapper = mountSettings()
    expect(wrapper.get('main').attributes('aria-label')).toBe('设置')
    expect(wrapper.findAll('.settings-tag').map((tab) => tab.text())).toEqual([
      '通用',
      '个性化',
      '模型',
      '对话',
      '阅读',
      '搜索',
      '学习记忆',
      '快捷键',
    ])
    const select = wrapper.findComponent(NSelect)
    expect(select.props('options').map((option) => option.label)).toContain('跟随系统')

    select.vm.$emit('update:value', 'en')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ language: 'en' })
  })

  it('reports a failed language save and keeps the current language', async () => {
    mocks.save.mockResolvedValueOnce({ ok: false, error: '保存失败' })
    const wrapper = mountSettings()
    wrapper.findComponent(NSelect).vm.$emit('update:value', 'en')
    await flushPromises()
    expect(locale.value).toBe('zh-CN')
    expect(mocks.message.error).toHaveBeenCalledWith('保存失败')
  })

  it('shows the theme picker on the personalization tab', async () => {
    const wrapper = mountSettings()
    await wrapper.findAll('.settings-tag')[1].trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('主题外观')
    expect(wrapper.findComponent(ThemePicker).exists()).toBe(true)
  })

  it('shows the chat limits on the 对话 tab and saves each valid change as a chat patch', async () => {
    const wrapper = mountSettings(makeSettings({ chat: { pagesBefore: 2, pagesAfter: 7, maxScreenshots: 3, maxQuotes: 4 } }))
    await wrapper.find('[data-testid="settings-tab-chat"]').trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('课件上下文范围')
    expect(wrapper.text()).toContain('最多使用前后各 5 页，实际范围受剩余输入预算限制')
    locale.value = 'en'
    await nextTick()
    expect(wrapper.text()).toContain('up to 5 pages on each side, depending on the remaining input budget')
    locale.value = 'zh-CN'
    await nextTick()
    const numbers = Object.fromEntries(wrapper.findAllComponents(NInputNumber)
      .map(input => [input.attributes('data-testid'), input]))
    expect(Object.keys(numbers)).toEqual([
      'settings-chat-pagesBefore', 'settings-chat-pagesAfter', 'settings-chat-imagesBefore', 'settings-chat-imagesAfter', 'settings-chat-maxScreenshots', 'settings-chat-maxQuotes',
      'settings-chat-maxAgentRounds',
    ])
    expect(numbers['settings-chat-pagesBefore'].props()).toMatchObject({ value: 2, min: 0, max: 20 })
    expect(numbers['settings-chat-pagesAfter'].props('value')).toBe(7)
    expect(numbers['settings-chat-imagesBefore'].props()).toMatchObject({ value: 0, min: 0, max: 2 })
    expect(numbers['settings-chat-imagesAfter'].props()).toMatchObject({ value: 0, min: 0, max: 7 })
    expect(numbers['settings-chat-maxScreenshots'].props()).toMatchObject({ value: 3, min: 1, max: 10 })
    expect(numbers['settings-chat-maxQuotes'].props()).toMatchObject({ value: 4, min: 1, max: 20 })
    expect(numbers['settings-chat-maxAgentRounds'].props()).toMatchObject({ value: 2, min: 1, max: 10 })

    numbers['settings-chat-maxQuotes'].vm.$emit('update:value', 6)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ chat: { maxQuotes: 6 } })
    // A cleared field or an unchanged value saves nothing.
    numbers['settings-chat-pagesBefore'].vm.$emit('update:value', null)
    numbers['settings-chat-pagesAfter'].vm.$emit('update:value', 7)
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledTimes(1)
    expect(numbers['settings-chat-maxQuotes'].props('value')).toBe(6)
  })

  it('clamps each image bound to its context bound and follows reduced context immediately', async () => {
    const wrapper = mountSettings(makeSettings({ chat: { pagesBefore: 2, pagesAfter: 3, imagesBefore: 1, imagesAfter: 2 } }))
    await wrapper.find('[data-testid="settings-tab-chat"]').trigger('click')
    const input = key => wrapper.findAllComponents(NInputNumber).find(item => item.attributes('data-testid') === `settings-chat-${key}`)
    expect(input('imagesBefore').props()).toMatchObject({ value: 1, min: 0, max: 2 })
    expect(input('imagesAfter').props()).toMatchObject({ value: 2, min: 0, max: 3 })
    input('imagesBefore').vm.$emit('update:value', 99)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ chat: { imagesBefore: 2 } })
    input('imagesAfter').vm.$emit('update:value', 99)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ chat: { imagesAfter: 3 } })
    input('pagesBefore').vm.$emit('update:value', 0)
    await flushPromises()
    input('pagesAfter').vm.$emit('update:value', 1)
    await flushPromises()
    expect(input('imagesBefore').props()).toMatchObject({ value: 0, max: 0 })
    expect(input('imagesAfter').props()).toMatchObject({ value: 1, max: 1 })
    wrapper.unmount()
  })

  it('shows the column switches and the Markdown heading depth on the 阅读 tab and the restore switch under 通用', async () => {
    const reading = { showExplanation: true, showChat: true, markdownHeadingDepth: 3, restoreLastSession: false }
    const wrapper = mountSettings(makeSettings({ reading }))
    const restore = wrapper.findAllComponents(NSwitch).find(item => item.attributes('data-testid') === 'settings-reading-restoreLastSession')
    expect(restore.props('value')).toBe(false)
    restore.vm.$emit('update:value', true)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ reading: { restoreLastSession: true } })

    await wrapper.find('[data-testid="settings-tab-reading"]').trigger('click')
    await nextTick()
    const switches = Object.fromEntries(wrapper.findAllComponents(NSwitch).map(item => [item.attributes('data-testid'), item]))
    expect(Object.keys(switches)).toEqual([
      'settings-reading-showExplanation', 'settings-reading-showChat', 'settings-reading-filterFormula',
    ])
    switches['settings-reading-showChat'].vm.$emit('update:value', false)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ reading: { showChat: false } })

    expect(wrapper.find('[data-testid="settings-beta-formula"]').exists()).toBe(false)
    expect(switches['settings-reading-filterFormula'].props('value')).toBe(true)
    switches['settings-reading-filterFormula'].vm.$emit('update:value', false)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ reading: { filterFormula: false } })

    const depth = wrapper.findAllComponents(NSelect).find(item => item.attributes('data-testid') === 'settings-reading-markdownHeadingDepth')
    expect(depth.props('value')).toBe(3)
    expect(depth.props('options').map(option => option.value)).toEqual([1, 2, 3, 4, 5, 6])
    depth.vm.$emit('update:value', 2)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ reading: { markdownHeadingDepth: 2 } })
    // The value already stored saves nothing.
    depth.vm.$emit('update:value', 2)
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledTimes(4)
  })

  it('offers 课件使用主题配色 (BETA) under the theme on the 个性化 tab, off by default', async () => {
    const reading = { showExplanation: true, showChat: true, markdownHeadingDepth: 3, restoreLastSession: false, themedDocuments: false }
    const wrapper = mountSettings(makeSettings({ reading }))
    await wrapper.find('[data-testid="settings-tab-personalization"]').trigger('click')
    await nextTick()
    const toggle = wrapper.findAllComponents(NSwitch).find(item => item.attributes('data-testid') === 'settings-reading-themedDocuments')
    expect(toggle.props('value')).toBe(false)
    expect(wrapper.find('[data-testid="settings-beta"]').text()).toBe('BETA')
    toggle.vm.$emit('update:value', true)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ reading: { themedDocuments: true } })
  })

  it('turns web search on, reorders the services by drag or arrow keys and stores one masked key per service on the 搜索 tab', async () => {
    const wrapper = mountSettings()
    await wrapper.find('[data-testid="settings-tab-search"]').trigger('click')
    await nextTick()
    const enabled = wrapper.findAllComponents(NSwitch).find(item => item.attributes('data-testid') === 'settings-search-enabled')
    expect(enabled.props('value')).toBe(false)
    enabled.vm.$emit('update:value', true)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ search: { enabled: true } })
    // On, but no service has a key yet: the warning says so, and every row says it is skipped.
    expect(wrapper.find('[data-testid="settings-search-missing-key"]').exists()).toBe(true)
    expect(wrapper.findAll('.search-skip')).toHaveLength(5)

    const rows = () => wrapper.findAll('[data-testid="settings-search-order"] > li').map(row => row.attributes('data-provider'))
    expect(rows()).toEqual(['bocha', 'tavily', 'brave', 'exa', 'deepseek'])
    // The list starts partway down the settings pane, not at the viewport origin.
    const pane = wrapper.get('.settings-detail').element
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 660)
    const list = wrapper.get('.search-providers').element
    list.getBoundingClientRect = () => new DOMRect(0, 120, 600, 500)
    Array.from(list.children).forEach((row, index) => {
      row.getBoundingClientRect = () => new DOMRect(0, 120 + index * 100, 600, 94)
    })
    const handle = wrapper.get('[data-testid="settings-search-drag-deepseek"]')
    const pointer = (type, clientY) => Object.assign(new MouseEvent(type, { clientX: 20, clientY }), { pointerId: 1 })
    handle.element.dispatchEvent(pointer('pointerdown', 536))
    window.dispatchEvent(pointer('pointermove', 140))
    window.dispatchEvent(pointer('pointerup', 140))
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ search: { order: ['deepseek', 'bocha', 'tavily', 'brave', 'exa'] } })
    expect(rows()).toEqual(['deepseek', 'bocha', 'tavily', 'brave', 'exa'])
    // ↓ on a handle moves that service one place down; ↑ on the top one does nothing.
    await wrapper.find('[data-testid="settings-search-drag-deepseek"]').trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ search: { order: ['bocha', 'deepseek', 'tavily', 'brave', 'exa'] } })
    const calls = mocks.save.mock.calls.length
    await wrapper.find('[data-testid="settings-search-drag-bocha"]').trigger('keydown', { key: 'ArrowUp' })
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledTimes(calls)

    const tavily = wrapper.find('[data-testid="settings-search-key-tavily"] input')
    expect(tavily.attributes('type')).toBe('password')
    await tavily.setValue('tvly-new')
    await tavily.trigger('blur')
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ search: { keys: { tavily: 'tvly-new' } } })
    expect(wrapper.find('[data-testid="settings-search-missing-key"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="settings-search-key-row-tavily"] .search-skip').exists()).toBe(false)
    await wrapper.find('[data-testid="settings-search-key-reveal-tavily"]').trigger('click')
    expect(wrapper.find('[data-testid="settings-search-key-tavily"] input').attributes('type')).toBe('text')
    // Blurring a key field that did not change saves nothing.
    const saved = mocks.save.mock.calls.length
    await wrapper.find('[data-testid="settings-search-key-brave"] input').trigger('blur')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledTimes(saved)
  })

  it('folds the group and individual services without losing keys, and rolls back a failed reorder', async () => {
    const wrapper = mountSettings()
    await wrapper.get('[data-testid="settings-tab-search"]').trigger('click')
    const group = wrapper.get('[data-testid="settings-search-toggle"]')
    const bocha = wrapper.get('[data-testid="settings-search-drag-bocha"]')
    const key = () => wrapper.get('[data-testid="settings-search-key-bocha"] input')
    await key().setValue('test-only')
    await key().trigger('blur')
    await flushPromises()
    await wrapper.get('[data-testid="settings-search-key-reveal-bocha"]').trigger('click')
    await bocha.trigger('click')
    expect(bocha.attributes('aria-expanded')).toBe('false')
    expect(wrapper.get('[data-testid="settings-search-drag-tavily"]').attributes('aria-expanded')).toBe('true')
    await group.trigger('click')
    expect(group.attributes('aria-expanded')).toBe('false')
    await group.trigger('click')
    expect(bocha.attributes('aria-expanded')).toBe('false')
    expect(mocks.save).toHaveBeenCalledTimes(1)
    mocks.save.mockResolvedValueOnce({ ok: false, error: 'Save failed' })
    await bocha.trigger('keydown', { key: 'ArrowDown', altKey: true })
    await flushPromises()
    expect(wrapper.get('.search-providers > li').attributes('data-provider')).toBe('bocha')
    expect(mocks.message.error).toHaveBeenCalledWith('Save failed')
    await bocha.trigger('click')
    expect(key().element.value).toBe('test-only')
    expect(key().attributes('type')).toBe('password')
  })

  it('lists the configured model rows; only non-default rows can be deleted', async () => {
    const wrapper = mountSettings()
    await openModelTab(wrapper)

    expect(wrapper.find('[data-testid="settings-model-default"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="settings-model-m2"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('快速模型')
    expect(wrapper.find('[data-testid="settings-remove-default"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="settings-remove-m2"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="settings-add-model"]').exists()).toBe(true)
  })

  it('stores the API key from settings masked, with a reveal toggle', async () => {
    const wrapper = mountSettings()
    await openModelTab(wrapper)

    const input = wrapper.find('[data-testid="settings-api-key-default"] input')
    expect(input.element.type).toBe('password')
    expect(input.element.value).toBe('sk-default-secret')

    await wrapper.find('[data-testid="settings-api-key-reveal-default"]').trigger('click')
    expect(wrapper.find('[data-testid="settings-api-key-default"] input').element.type).toBe('text')
    await wrapper.find('[data-testid="settings-api-key-reveal-default"]').trigger('click')
    expect(wrapper.find('[data-testid="settings-api-key-default"] input').element.type).toBe('password')
  })

  it('saves edited row fields as a whole model list (keeping every API key)', async () => {
    const wrapper = mountSettings()
    await openModelTab(wrapper)

    const baseUrl = wrapper.find('[data-testid="settings-base-url-m2"] input')
    await baseUrl.setValue('https://changed.example.com/v1')
    await baseUrl.trigger('blur')
    await flushPromises()

    const models = modelPayload()
    expect(models).toHaveLength(2)
    expect(models[0].id).toBe('default')
    expect(models[1]).toMatchObject({
      id: 'm2', baseUrl: 'https://changed.example.com/v1', apiKey: 'sk-fast-secret', name: '快速模型',
    })
  })

  it('adds a row with a new id and saves the list', async () => {
    const wrapper = mountSettings()
    await openModelTab(wrapper)

    await wrapper.find('[data-testid="settings-add-model"]').trigger('click')
    await flushPromises()

    const models = modelPayload()
    expect(models).toHaveLength(3)
    expect(models[0].id).toBe('default')
    expect(models[2].id).not.toBe('default')
    expect(models[2].id).not.toBe('m2')
    expect(models[2]).toMatchObject({ contextWindowTokens: 131072, reasoningEffort: 'none', imageInput: true, toolCalls: true })
  })

  it('deletes a row only after the second click and lets all six features fall back to default', async () => {
    const features = ['explain', 'question', 'compaction', 'memoryExtract', 'memoryConsolidate', 'translate']
    const wrapper = mountSettings(makeSettings({ features: Object.fromEntries(features.map(key => [key, 'm2'])) }))
    await openModelTab(wrapper)

    const remove = wrapper.find('[data-testid="settings-remove-m2"]')
    mocks.state.saving.value = true // The preceding input has just blurred.
    try {
      await remove.trigger('click')
      expect(remove.text()).toBe('确认删除')
    } finally {
      mocks.state.saving.value = false
    }
    expect(mocks.save).not.toHaveBeenCalled()

    await wrapper.find('[data-testid="settings-remove-m2"]').trigger('click')
    await flushPromises()
    expect(modelPayload()).toHaveLength(1)
    expect(modelPayload()[0].id).toBe('default')
    for (const key of features) {
      expect(mocks.state.settings.value.features[key]).toBe('default')
      expect(wrapper.get(`[data-testid="settings-feature-${key}"]`).text()).toContain('默认模型')
    }
    expect(wrapper.find('[data-testid="settings-model-m2"]').exists()).toBe(false)
  })

  it.each([false, true])('preserves edits made while removing a model without replaying or undoing the removal (success: %s)', async (success) => {
    const wrapper = mountSettings()
    await openModelTab(wrapper)
    const gate = Promise.withResolvers()
    const persist = mocks.save.getMockImplementation()
    mocks.save.mockImplementationOnce(async patch => {
      await gate.promise
      return success ? persist(patch) : { ok: false, error: '接口地址无效' }
    })
    const url = wrapper.get('[data-testid="settings-base-url-default"] input')
    if (!success) await url.setValue('invalid')
    const remove = wrapper.get('[data-testid="settings-remove-m2"]')
    await remove.trigger('click')
    await remove.trigger('click')
    expect(modelPayload().map(row => row.id)).toEqual(['default'])
    // Only the latest completed edit can follow the removal. Unfinished input stays local.
    await url.setValue('https://first.example.com/v1')
    await url.trigger('blur')
    await url.setValue('https://changed.example.com/v1')
    await url.trigger('blur')
    const model = wrapper.get('[data-testid="settings-model-id-default"] input')
    await model.setValue('unfinished')
    gate.resolve()
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledTimes(2)
    expect(modelPayload()[0]).toMatchObject({ baseUrl: 'https://changed.example.com/v1', model: DEFAULT_ROW.model })
    expect(model.element.value).toBe('unfinished')
    expect(modelPayload().map(row => row.id)).toEqual(success ? ['default'] : ['default', 'm2'])
    expect(wrapper.find('[data-testid="settings-model-m2"]').exists()).toBe(!success)
    expect(wrapper.get('[data-testid="settings-feature-question"]').text()).toContain(success ? '默认模型' : '快速模型')
    if (!success) {
      expect(mocks.message.error).toHaveBeenCalledWith('接口地址无效')
      expect(modelPayload()[1]).toEqual(FAST_ROW)
    }
    await model.trigger('blur')
    await flushPromises()
    expect(modelPayload()[0].model).toBe('unfinished')
  })

  it.each([false, true])('keeps a fast switch back to the original selection through queued writes (last save succeeds: %s)', async (success) => {
    const wrapper = mountSettings()
    await openModelTab(wrapper)
    const select = wrapper.findAllComponents(NSelect).find(item => item.attributes('data-testid') === 'settings-feature-explain')
    const first = Promise.withResolvers(), second = Promise.withResolvers()
    const persist = mocks.save.getMockImplementation()
    mocks.save.mockImplementationOnce(async patch => {
      await first.promise
      return persist(patch)
    }).mockImplementationOnce(async patch => {
      await second.promise
      return success ? persist(patch) : { ok: false, error: '保存失败' }
    })
    select.vm.$emit('update:value', 'm2')
    await nextTick()
    expect(select.props('value')).toBe('m2')
    select.vm.$emit('update:value', 'default')
    first.resolve()
    await flushPromises()
    expect(mocks.state.settings.value.features.explain).toBe('m2')
    expect(select.props('value')).toBe('default')
    second.resolve()
    await flushPromises()
    const expected = success ? 'default' : 'm2'
    expect(mocks.state.settings.value.features.explain).toBe(expected)
    expect(select.props('value')).toBe(expected)
    if (!success) expect(mocks.message.error).toHaveBeenCalledWith('保存失败')
  })

  it('saves per-row image/tool switches as part of the model list', async () => {
    const wrapper = mountSettings()
    await openModelTab(wrapper)

    const switches = wrapper.findAllComponents(NSwitch)
    expect(switches).toHaveLength(5)
    expect(wrapper.text()).toContain('关闭后只发送页面文字，不再发送页面截图')

    switches[0].vm.$emit('update:value', false)
    await flushPromises()
    let models = modelPayload()
    expect(models[0]).toMatchObject({ id: 'default', imageInput: false, apiKey: 'sk-default-secret' })

    mocks.save.mockClear()
    switches[3].vm.$emit('update:value', false)
    await flushPromises()
    models = modelPayload()
    expect(models[1]).toMatchObject({ id: 'm2', toolCalls: false })
  })

  it('changes feature model selects and the global context-compaction switch', async () => {
    const wrapper = mountSettings()
    await openModelTab(wrapper)

    expect(wrapper.text()).toContain('功能模型')
    expect(wrapper.text()).toContain('记忆提取')
    expect(wrapper.text()).toContain('记忆整理')
    expect(wrapper.text()).toContain('翻译')
    expect(wrapper.text()).toContain('每个功能默认使用默认模型')
    const selects = wrapper.findAllComponents(NSelect)
    expect(selects).toHaveLength(8)
    // Every select shows the saved row; features never picked show the default model.
    expect(wrapper.find('[data-testid="settings-feature-translate"]').text()).toContain('默认模型')
    expect(wrapper.find('[data-testid="settings-feature-memoryExtract"]').text()).toContain('默认模型')
    expect(wrapper.find('[data-testid="settings-feature-memoryConsolidate"]').text()).toContain('快速模型')
    selects[2].vm.$emit('update:value', 'm2')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ features: { explain: 'm2' } })

    mocks.save.mockClear()
    const switches = wrapper.findAllComponents(NSwitch)
    switches[4].vm.$emit('update:value', false)
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ capabilities: { contextCompaction: false } })
  })
})


describe('SettingsPage · 学习记忆 tab', () => {
  it('loads /api/profile and lists switches, profile slots and memory chunks', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)

    expect(mocks.profile).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="settings-memory-enabled"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="settings-personalization-enabled"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('记录学习记忆')
    expect(wrapper.text()).toContain('回答时参考学习记忆')
    expect(wrapper.text()).toContain('1 条有效 · 1 条已停用')

    const facts = wrapper.findAll('[data-testid="memory-fact-row"]')
    expect(facts).toHaveLength(2)
    expect(facts[0].text()).toContain('学习目标')
    expect(facts[0].text()).toContain('准备期末')
    expect(facts[0].find('.slot-conf-text').text()).toBe('75%')
    expect(facts[1].text()).toContain('已停用')
    expect(facts[1].find('.slot-restore-btn').text()).toBe('恢复')

    expect(wrapper.findAll('[data-testid="memory-chunk-row"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('用户喜欢例子')
    expect(wrapper.text()).toContain('1 条可用于上下文的片段')
  })

  it('collapses 用户画像 and 记忆片段 independently, keeping data and the switches untouched', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const profileToggle = wrapper.find('[data-testid="settings-profile-toggle"]')
    const chunksToggle = wrapper.find('[data-testid="settings-chunks-toggle"]')
    expect(profileToggle.element.tagName).toBe('BUTTON')
    expect(profileToggle.attributes('aria-expanded')).toBe('true')
    expect(chunksToggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('[data-testid="memory-fact-row"]').isVisible()).toBe(true)
    expect(wrapper.find('[data-testid="memory-chunk-row"]').isVisible()).toBe(true)

    await profileToggle.trigger('click')
    expect(profileToggle.attributes('aria-expanded')).toBe('false')
    // 收起只是隐藏：内容仍在 DOM 里（不重新读取、不删数据），另一栏照常显示。
    expect(wrapper.find('#settings-profile-content').attributes('style')).toContain('display: none')
    expect(wrapper.find('[data-testid="memory-fact-row"]').exists()).toBe(true)
    expect(wrapper.find('#settings-chunks-content').attributes('style') ?? '').not.toContain('display: none')
    expect(mocks.profile).toHaveBeenCalledTimes(1)

    // 展开后内容原样回来。
    await profileToggle.trigger('click')
    expect(profileToggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('#settings-profile-content').attributes('style') ?? '').not.toContain('display: none')
    expect(wrapper.findAll('[data-testid="memory-fact-row"]')).toHaveLength(2)

    await chunksToggle.trigger('click')
    expect(chunksToggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('#settings-chunks-content').attributes('style')).toContain('display: none')
    expect(wrapper.find('#settings-profile-content').attributes('style') ?? '').not.toContain('display: none')
    // 开关不受折叠影响。
    wrapper.findAllComponents(NSwitch)[0].vm.$emit('update:value', false)
    await flushPromises()
    expect(mocks.save).toHaveBeenLastCalledWith({ capabilities: { memory: false } })
    expect(mocks.profile).toHaveBeenCalledTimes(1)
  })

  it('shows empty states when there is no learned data', async () => {
    mocks.profile.mockResolvedValue(profilePayload([], []))
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    expect(wrapper.text()).toContain('暂无画像条目')
    expect(wrapper.text()).toContain('暂无记忆片段')
    expect(wrapper.text()).toContain('0 条可用于上下文的片段')
  })

  it('persists the two capability switches through /api/settings', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const switches = wrapper.findAllComponents(NSwitch)
    expect(switches).toHaveLength(2)

    switches[0].vm.$emit('update:value', false)
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ capabilities: { memory: false } })

    mocks.save.mockClear()
    switches[1].vm.$emit('update:value', false)
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ capabilities: { personalization: false } })
  })

  it('disables a slot with a second click and merges the server row locally', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const first = wrapper.findAll('[data-testid="memory-fact-row"]')[0]

    await first.find('.setting-row-item-trash').trigger('click')
    await nextTick()
    const confirm = first.find('.setting-row-item-confirm')
    expect(confirm.text()).toBe('确认停用')

    mocks.updateSlot.mockResolvedValue({
      ok: true, slot: { id: 'f1', status: 'outdated', content: '准备期末', cross_slot_superseded_ids: [] },
    })
    await confirm.trigger('click')
    await flushPromises()
    expect(mocks.updateSlot).toHaveBeenCalledWith('f1', { status: 'outdated' })
    expect(wrapper.text()).toContain('0 条有效 · 2 条已停用')
    expect(mocks.profile).toHaveBeenCalledTimes(1)
    expect(mocks.message.success).toHaveBeenCalledWith('已停用')
  })

  it('restores a disabled slot', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const paused = wrapper.findAll('[data-testid="memory-fact-row"]')[1]

    expect(paused.get('.slot-source').text()).toBe('自动整理')
    mocks.updateSlot.mockResolvedValue({ ok: true, slot: { id: 'f2', status: 'active', content: '中文讲解', memory_pipeline_managed: 0 } })
    await paused.find('.slot-restore-btn').trigger('click')
    await flushPromises()
    expect(mocks.updateSlot).toHaveBeenCalledWith('f2', { status: 'active' })
    expect(paused.get('.slot-source').text()).toBe('智能体维护')
    expect(wrapper.text()).toContain('2 条有效')
  })

  it.each(['loading', 'open', 'collapsed'])('refreshes a superseded sibling with %s evidence and rejects stale state', async (state) => {
    const sibling = { ...SLOTS[0], fact_id: 'f3', value: '复习期中', status: 'outdated' }
    mocks.profile.mockResolvedValueOnce(profilePayload([SLOTS[0], sibling, SLOTS[1]]))
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const [first, restored, other] = wrapper.findAll('[data-testid="memory-fact-row"]')
    const stale = Promise.withResolvers()
    const old = historyPayload('停用前的证据')
    Object.assign(old.evidence, { fact_id: 'f1', status: 'active', evidence_version: 'old' })
    mocks.slotEvidence.mockReturnValueOnce(stale.promise)
    await first.get('.slot-toggle').trigger('click')
    if (state !== 'loading') {
      stale.resolve(old)
      await flushPromises()
      expect(first.get('.ev-content').text()).toBe('停用前的证据')
      await first.get('.ev-trash').trigger('click')
      expect(first.get('.ev-confirm').text()).toBe('确认删除')
    }
    if (state === 'collapsed') {
      await other.get('.slot-toggle').trigger('click')
      await flushPromises()
      await other.get('.slot-manage-actions > .slot-action').trigger('click')
      await other.get('.slot-edit-input').setValue('另一条的草稿')
      await other.get('.ev-trash').trigger('click')
    }
    const fresh = historyPayload('停用后的证据')
    Object.assign(fresh.evidence, { fact_id: 'f1', status: 'outdated' })
    mocks.slotEvidence.mockResolvedValueOnce(fresh)
    mocks.updateSlot.mockResolvedValueOnce({
      ok: true, slot: { id: 'f3', status: 'active', cross_slot_superseded_ids: ['f1'] },
    })
    await restored.get('.slot-restore-btn').trigger('click')
    await flushPromises()
    if (state === 'loading') {
      stale.resolve(old)
      await flushPromises()
    }
    expect(first.get('.slot-restore-btn').text()).toBe('恢复')
    expect(restored.find('.slot-restore-btn').exists()).toBe(false)
    expect(wrapper.text()).toContain('1 条有效 · 2 条已停用')
    if (state === 'collapsed') {
      expect(other.get('.slot-edit-input').element.value).toBe('另一条的草稿')
      expect(other.get('.ev-confirm').text()).toBe('确认删除')
      await first.get('.slot-toggle').trigger('click')
    }
    expect(first.get('.ev-content').text()).toBe('停用后的证据')
    expect(first.find('.ev-confirm').exists()).toBe(false)
    await first.get('.ev-trash').trigger('click')
    await first.get('.ev-confirm').trigger('click')
    await flushPromises()
    expect(mocks.deleteEvidence).toHaveBeenCalledWith('f1', 'superseded:0', 'revised')
  })

  it('expands evidence, rolls back a historical value and unlinks an evidence ref', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const first = wrapper.findAll('[data-testid="memory-fact-row"]')[0]

    await first.find('.slot-toggle').trigger('click')
    await flushPromises()
    expect(mocks.slotEvidence).toHaveBeenCalledWith('f1')
    const items = wrapper.findAll('.slot-evidence-item')
    expect(items).toHaveLength(2)
    expect(items[0].text()).toContain('被替换的历史值')
    expect(items[0].find('.slot-rollback').text()).toBe('回滚')

    await items[0].find('.slot-rollback').trigger('click')
    await flushPromises()
    expect(mocks.restoreSlot).toHaveBeenCalledWith('f1', 0, 'original')

    mocks.slotEvidence.mockClear()
    const again = wrapper.findAll('[data-testid="memory-fact-row"]')[0]
    const deleteButton = again.findAll('.slot-evidence-item')[1].find('.setting-row-item-trash')
    await deleteButton.trigger('click')
    await nextTick()
    const confirm = again.findAll('.slot-evidence-item')[1].find('.setting-row-item-confirm')
    expect(confirm.text()).toBe('确认删除')
    await confirm.trigger('click')
    await flushPromises()
    expect(mocks.deleteEvidence).toHaveBeenCalledWith('f1', 'memory_output:o1', 'original')
    expect(mocks.slotEvidence).toHaveBeenCalledWith('f1')
  })

  it.each(['rollback', 'edit'])('requires fresh confirmation when %s reuses the same history index', async (operation) => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const first = wrapper.get('[data-testid="memory-fact-row"]')
    await first.get('.slot-toggle').trigger('click')
    await flushPromises()
    await first.get('.ev-trash').trigger('click')
    expect(first.get('.ev-confirm').text()).toBe('确认删除')
    const write = Promise.withResolvers()
    mocks.slotEvidence.mockResolvedValueOnce(historyPayload('准备期末'))
    if (operation === 'rollback') {
      mocks.restoreSlot.mockReturnValueOnce(write.promise)
      await first.get('.slot-rollback').trigger('click')
    } else {
      mocks.updateSlot.mockReturnValueOnce(write.promise)
      await first.get('.slot-manage-actions > .slot-action').trigger('click')
      await first.get('.slot-edit-input').setValue('旧目标')
      await first.get('.slot-action-primary').trigger('click')
    }
    expect(first.find('.ev-confirm').exists()).toBe(false)
    expect(first.get('.ev-trash').element.disabled).toBe(true)
    expect(first.get('.slot-rollback').element.disabled).toBe(true)
    write.resolve({ ok: true, slot: { id: 'f1', content: '旧目标' } })
    await flushPromises()
    expect(first.get('.ev-content').text()).toBe('准备期末')
    await first.get('.ev-trash').trigger('click')
    expect(mocks.deleteEvidence).not.toHaveBeenCalled()
    const deletion = Promise.withResolvers()
    mocks.deleteEvidence.mockReturnValueOnce(deletion.promise)
    await first.get('.ev-confirm').trigger('click')
    expect(first.get('.slot-rollback').element.disabled).toBe(true)
    expect(first.get('.ev-confirm').element.disabled).toBe(true)
    mocks.slotEvidence.mockResolvedValueOnce({ ok: true, evidence: { evidence_version: 'after-delete', evidence: [] } })
    deletion.resolve({ ok: true, removed: { fact_id: 'f1', evidence_count: 0 } })
    await flushPromises()
    expect(mocks.deleteEvidence).toHaveBeenCalledWith('f1', 'superseded:0', 'revised')
    expect(first.find('.slot-evidence-item').exists()).toBe(false)
  })

  it.each(['delete', 'rollback'])('refreshes only the conflicting slot after an external change during %s', async (operation) => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const [first, second] = wrapper.findAll('[data-testid="memory-fact-row"]')
    await first.get('.slot-toggle').trigger('click')
    await flushPromises()
    const write = Promise.withResolvers()
    const action = operation === 'delete' ? mocks.deleteEvidence : mocks.restoreSlot
    const target = operation === 'delete' ? 'superseded:0' : 0
    action.mockReturnValueOnce(write.promise)
    if (operation === 'delete') {
      await first.get('.ev-trash').trigger('click')
      await first.get('.ev-confirm').trigger('click')
    } else {
      await first.get('.slot-rollback').trigger('click')
    }
    expect(action).toHaveBeenCalledWith('f1', target, 'original')
    await second.get('.slot-toggle').trigger('click')
    await flushPromises()
    await second.get('.slot-manage-actions > .slot-action').trigger('click')
    await second.get('.slot-edit-input').setValue('保留我的草稿')
    await second.get('.ev-trash').trigger('click')
    const fresh = historyPayload('准备期末')
    Object.assign(fresh.evidence, {
      fact_id: 'f1', value: '阅读器刚写入的新目标', status: 'outdated', evidence_count: 1,
      confidence: 0.68, effective_confidence: 0.64, memory_pipeline_managed: 1,
    })
    mocks.slotEvidence.mockResolvedValueOnce(fresh)
    const error = '画像证据已更新，请核对后重试。'
    write.resolve({ ok: false, status: 409, error })
    await flushPromises()
    expect(mocks.message.error).toHaveBeenCalledWith(error)
    expect(mocks.message.success).not.toHaveBeenCalled()
    expect(action).toHaveBeenCalledTimes(1)
    expect(mocks.profile).toHaveBeenCalledTimes(1)
    expect(second.get('.slot-edit-input').element.value).toBe('保留我的草稿')
    expect(second.get('.ev-confirm').text()).toBe('确认删除')
    expect(first.get('.profile-slot-value').text()).toBe('阅读器刚写入的新目标')
    expect(first.get('.slot-conf-text').text()).toBe('64%')
    expect(first.get('.slot-restore-btn').text()).toBe('恢复')
    await first.get('.slot-toggle').trigger('click')
    expect(first.get('.ev-content').text()).toBe('准备期末')
    if (operation === 'delete') {
      await first.get('.ev-trash').trigger('click')
      expect(action).toHaveBeenCalledTimes(1)
      await first.get('.ev-confirm').trigger('click')
    } else {
      await first.get('.slot-rollback').trigger('click')
    }
    await flushPromises()
    expect(action).toHaveBeenLastCalledWith('f1', target, 'revised')
    await wrapper.get('[data-testid="settings-tab-general"]').trigger('click')
    await openMemoryTab(wrapper)
  })

  it('does not strand a second slot loading when the first slot refreshes after a write', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const [first, second] = wrapper.findAll('[data-testid="memory-fact-row"]')
    await first.get('.slot-toggle').trigger('click')
    await flushPromises()
    const write = Promise.withResolvers(), evidence = Promise.withResolvers()
    mocks.updateSlot.mockReturnValueOnce(write.promise)
    await first.get('.slot-manage-actions > .slot-action').trigger('click')
    await first.get('.slot-edit-input').setValue('准备期中')
    await first.get('.slot-action-primary').trigger('click')
    mocks.slotEvidence.mockReturnValueOnce(evidence.promise).mockResolvedValueOnce(historyPayload('准备期末'))
    await second.get('.slot-toggle').trigger('click')
    write.resolve({ ok: true, slot: { id: 'f1', content: '准备期中' } })
    await flushPromises()
    evidence.resolve(historyPayload('英文讲解'))
    await flushPromises()
    expect(second.get('.ev-content').text()).toBe('英文讲解')
    await first.get('.slot-toggle').trigger('click')
    expect(first.get('.ev-content').text()).toBe('准备期末')
    await second.get('.slot-toggle').trigger('click')
    expect(second.get('.ev-content').text()).toBe('英文讲解')
    expect(mocks.slotEvidence).toHaveBeenCalledTimes(3)
  })

  it.each(['refresh', 'reload'])('discards an older evidence response for the same slot after a %s', async (operation) => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const stale = Promise.withResolvers()
    mocks.slotEvidence.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(historyPayload('新证据'))
    await wrapper.get('.slot-toggle').trigger('click')
    if (operation === 'reload') {
      await wrapper.get('[data-testid="settings-tab-general"]').trigger('click')
      await openMemoryTab(wrapper)
      await wrapper.get('.slot-toggle').trigger('click')
    } else {
      await wrapper.get('.slot-conf-actions .slot-action').trigger('click')
    }
    await flushPromises()
    expect(wrapper.get('.ev-content').text()).toBe('新证据')
    stale.resolve(historyPayload('过时证据'))
    await flushPromises()
    expect(wrapper.get('.ev-content').text()).toBe('新证据')
  })

  it('keeps an unsaved edit while restoring another slot and keeps a newer edit after a late save', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const [first, second] = wrapper.findAll('[data-testid="memory-fact-row"]')
    await first.get('.slot-toggle').trigger('click')
    await first.get('.slot-manage-actions > .slot-action').trigger('click')
    await first.get('.slot-edit-input').setValue('新目标')
    mocks.updateSlot.mockResolvedValueOnce({ ok: true, slot: { id: 'f2', status: 'active' } })
    await second.get('.slot-restore-btn').trigger('click')
    await flushPromises()
    expect(second.find('.slot-restore-btn').exists()).toBe(false)
    expect(first.get('.slot-edit-input').element.value).toBe('新目标')
    const write = Promise.withResolvers()
    mocks.updateSlot.mockReturnValueOnce(write.promise)
    await first.get('.slot-action-primary').trigger('click')
    await second.get('.slot-toggle').trigger('click')
    await second.get('.slot-manage-actions > .slot-action').trigger('click')
    await second.get('.slot-edit-input').setValue('双语讲解')
    write.resolve({ ok: true, slot: { id: 'f1', content: '新目标' } })
    await flushPromises()
    expect(first.get('.profile-slot-value').text()).toBe('新目标')
    expect(second.get('.slot-edit-input').element.value).toBe('双语讲解')
  })

  it('does not close a reopened editor even if its draft matches a pending save', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const write = Promise.withResolvers()
    mocks.updateSlot.mockReturnValueOnce(write.promise)
    await wrapper.get('.slot-toggle').trigger('click')
    await wrapper.get('.slot-manage-actions > .slot-action').trigger('click')
    await wrapper.get('.slot-edit-input').setValue('第二次编辑')
    await wrapper.get('.slot-action-primary').trigger('click')
    await wrapper.get('.slot-manage-actions .slot-action:not(.slot-action-primary)').trigger('click')
    await wrapper.get('.slot-manage-actions > .slot-action').trigger('click')
    await wrapper.get('.slot-edit-input').setValue('第二次编辑')
    write.resolve({ ok: true, slot: { id: 'f1', content: '第二次编辑' } })
    await flushPromises()
    expect(wrapper.get('.slot-edit-input').element.value).toBe('第二次编辑')
  })

  it('localizes evidence roles, session identifiers and consolidation actions, preserving message content', async () => {
    const session = 'dc88a747-9656-41a5-8a11-75f51dcebce6'
    const evidence = [
      { ref: 'event:chat_message:12', kind: 'event', kind_label: '对话消息', title: '用户消息', content: '原问题' },
      { ref: 'event:chat_message:13', kind: 'event', kind_label: '对话消息', title: '助手消息', content: '原回答' },
      { ref: 'memory_output:o1', kind: 'memory_output', kind_label: '会话记忆摘要', title: `会话 ${session}`, content: '' },
      { ref: 'memory_output:o2', kind: 'memory_output', kind_label: '会话记忆摘要', title: '会话 3', content: '' },
      ...['replace', 'deprecate', 'conflict', 'archive'].map(action => ({
        ref: `audit:${action}`, kind: 'audit', kind_label: '变更记录', title: `memory_${action}`, content: '',
      })),
    ]
    mocks.slotEvidence.mockResolvedValueOnce({ ok: true, evidence: { evidence_version: 'localized', evidence } })
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    await wrapper.get('.slot-toggle').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.ev-content').slice(4).map(item => item.text()))
      .toEqual(['替换条目', '标记为过时', '标记为冲突', '归档条目'])
    locale.value = 'en'
    await nextTick()
    expect(wrapper.findAll('.ev-role').map(item => item.text())).toEqual(['User message', 'Assistant message'])
    expect(wrapper.findAll('.ev-content').map(item => item.text())).toEqual([
      '原问题', '原回答', `Session ${session}`, 'Session 3',
      'Entry replaced', 'Marked as outdated', 'Marked as conflicting', 'Entry archived',
    ])
  })

  it('removes stale history on a failed refresh and retries when the entry reopens', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const toggle = wrapper.get('.slot-toggle')
    await toggle.trigger('click')
    await flushPromises()
    mocks.slotEvidence.mockResolvedValueOnce({ ok: false, error: '无法读取历史' })
      .mockResolvedValueOnce(historyPayload('准备期末'))
    await wrapper.get('.slot-rollback').trigger('click')
    await flushPromises()
    expect(wrapper.get('.slot-evidence-state').text()).toBe('无法读取历史')
    expect(wrapper.find('.ev-trash').exists()).toBe(false)
    await toggle.trigger('click')
    await toggle.trigger('click')
    await flushPromises()
    expect(wrapper.get('.ev-content').text()).toBe('准备期末')
  })

  it('edits a slot value and keeps it disabled/active as returned', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const first = () => wrapper.findAll('[data-testid="memory-fact-row"]')[0]
    await first().find('.slot-toggle').trigger('click')
    await flushPromises()

    mocks.updateSlot.mockResolvedValue({
      ok: true, slot: { id: 'f1', status: 'active', content: '准备期中', confidence: 0.81 },
    })
    const edit = first().findAll('.slot-action').find(button => button.text() === '编辑内容')
    await edit.trigger('click')
    await nextTick()
    await first().find('.slot-edit-input').setValue('准备期中')
    const save = first().findAll('.slot-action').find(button => button.text() === '保存')
    await save.trigger('click')
    await flushPromises()

    expect(mocks.updateSlot).toHaveBeenCalledWith('f1', { value: '准备期中' })
    expect(wrapper.text()).toContain('准备期中')
    expect(mocks.message.success).toHaveBeenCalledWith('已保存，旧内容保留在历史值里')
  })

  it('deletes a memory chunk only after the second click', async () => {
    const wrapper = mountSettings()
    await openMemoryTab(wrapper)
    const chunk = wrapper.find('[data-testid="memory-chunk-row"]')

    await chunk.find('.setting-row-item-trash').trigger('click')
    await nextTick()
    const confirm = chunk.find('.setting-row-item-confirm')
    expect(confirm.text()).toBe('确认删除')
    await confirm.trigger('click')
    await flushPromises()

    expect(mocks.deleteChunk).toHaveBeenCalledWith('c1')
    expect(wrapper.find('[data-testid="memory-chunk-row"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('0 条可用于上下文的片段')
    expect(mocks.message.success).toHaveBeenCalledWith('已删除')
  })
})

describe('ThemePicker', () => {
  it('applies the theme instantly and persists it', async () => {
    const runtime = useThemeRuntime()
    const wrapper = mount(ThemePicker, { global: { stubs: { teleport: true } } })
    wrapper.findComponent(NSelect).vm.$emit('update:value', 'nord')
    await flushPromises()

    expect(mocks.save).toHaveBeenCalledWith({ theme: 'nord' })
    expect(runtime.key).toBe('nord')
    expect(mocks.message.error).not.toHaveBeenCalled()
  })

  it('rolls back when saving fails', async () => {
    const runtime = useThemeRuntime()
    const initial = runtime.key
    mocks.save.mockResolvedValueOnce({ ok: false, error: '主题保存失败' })
    const wrapper = mount(ThemePicker, { global: { stubs: { teleport: true } } })
    wrapper.findComponent(NSelect).vm.$emit('update:value', 'nord')
    await flushPromises()

    expect(runtime.key).toBe(initial)
    expect(mocks.message.error).toHaveBeenCalledWith('主题保存失败')
  })
})
