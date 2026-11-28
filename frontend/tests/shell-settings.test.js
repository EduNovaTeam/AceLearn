import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { NSelect, NSwitch } from 'naive-ui'

const mocks = vi.hoisted(() => {
  const message = { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }
  return { message, save: vi.fn(), state: { settings: null, loadError: null, loading: null } }
})

vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useMessage: () => mocks.message }
})
vi.mock('@/composables/useAppSettings.js', async () => {
  const { ref, readonly } = await import('vue')
  mocks.state.settings = ref(null)
  mocks.state.loadError = ref('')
  mocks.state.loading = ref(false)
  return {
    useAppSettings: () => ({
      settings: readonly(mocks.state.settings),
      loadError: readonly(mocks.state.loadError),
      loading: readonly(mocks.state.loading),
    }),
    saveAppSettings: (...args) => mocks.save(...args),
  }
})

import { languagePreference, locale, setLanguagePreference } from '@/i18n/Index.js'
import { applyTheme, useThemeRuntime } from '@/theme/ThemeRuntime.js'
import UserSettingsModal from '@/components/MainPage-components/UserSettingsModal.vue'
import ThemePicker from '@/components/MainPage-components/ThemePicker.vue'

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
    features: { explain: 'default', question: 'm2', compaction: 'default' },
    capabilities: { contextCompaction: true },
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
    for (const key of ['explain', 'question', 'compaction']) {
      if (!next.models.some(row => row.id === next.features[key])) next.features[key] = 'default'
    }
  }
  if (patch.features) Object.assign(next.features, patch.features)
  if (patch.capabilities) Object.assign(next.capabilities, patch.capabilities)
  return next
}

function mountSettings(settings = makeSettings()) {
  mocks.state.settings.value = settings
  return mount(UserSettingsModal, {
    props: { show: true },
    global: { stubs: { teleport: true } },
  })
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
})

describe('UserSettingsModal', () => {
  it('renders the three tabs, with 跟随系统 for auto, and saves the language through /api/settings', async () => {
    const wrapper = mountSettings()
    expect(wrapper.find('.app-modal-card').exists()).toBe(true)
    expect(wrapper.findAll('.settings-tag').map((tab) => tab.text())).toEqual([
      '通用',
      '个性化',
      '模型',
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

  it('deletes a row only after the second click and lets features fall back to default', async () => {
    const wrapper = mountSettings()
    await openModelTab(wrapper)

    const remove = wrapper.find('[data-testid="settings-remove-m2"]')
    await remove.trigger('click')
    expect(remove.text()).toBe('确认删除')
    expect(mocks.save).not.toHaveBeenCalled()

    await wrapper.find('[data-testid="settings-remove-m2"]').trigger('click')
    await flushPromises()
    expect(modelPayload()).toHaveLength(1)
    expect(modelPayload()[0].id).toBe('default')
    // question referenced m2; the server (mock) fell it back to default.
    expect(mocks.state.settings.value.features.question).toBe('default')
    expect(wrapper.find('[data-testid="settings-model-m2"]').exists()).toBe(false)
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
    const selects = wrapper.findAllComponents(NSelect)
    expect(selects).toHaveLength(5)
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
