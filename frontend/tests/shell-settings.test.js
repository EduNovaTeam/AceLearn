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

function makeSettings(overrides = {}) {
  return {
    theme: 'rose-pine-dawn',
    language: 'zh-CN',
    model: {
      baseUrl: 'https://api.example.com/v1',
      apiKeySet: true,
      model: 'deepseek-chat',
      contextWindowTokens: 131072,
      reasoningEffort: 'none',
      features: { explain: '', question: 'deepseek-reasoner', compaction: '' },
    },
    capabilities: { imageInput: true, toolCalls: true, contextCompaction: true },
    ...overrides,
  }
}

function mountSettings(settings = makeSettings()) {
  mocks.state.settings.value = settings
  return mount(UserSettingsModal, {
    props: { show: true },
    global: { stubs: { teleport: true } },
  })
}

async function openTab(wrapper, index) {
  await wrapper.findAll('.settings-tag')[index].trigger('click')
  await nextTick()
}

beforeEach(() => {
  locale.value = 'zh-CN'
  setLanguagePreference('zh-CN')
  languagePreference.value = 'zh-CN'
  applyTheme('rose-pine-dawn')
  mocks.save.mockReset()
  mocks.save.mockImplementation(async (patch) => ({ ok: true, settings: makeSettings(patch) }))
  mocks.message.error.mockClear()
})

describe('UserSettingsModal', () => {
  it('renders the three tabs and saves the language choice through /api/settings', async () => {
    const wrapper = mountSettings()
    expect(wrapper.find('.app-modal-card').exists()).toBe(true)
    expect(wrapper.findAll('.settings-tag').map((tab) => tab.text())).toEqual([
      '通用',
      '个性化',
      '模型',
    ])

    const select = wrapper.findComponent(NSelect)
    select.vm.$emit('update:value', 'en')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ language: 'en' })
  })

  it('reports a failed language save and keeps the current language', async () => {
    mocks.save.mockResolvedValueOnce({ ok: false, error: '保存失败' })
    const wrapper = mountSettings()
    wrapper.findComponent(NSelect).vm.$emit('update:value', 'en')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ language: 'en' })
    expect(locale.value).toBe('zh-CN')
    expect(mocks.message.error).toHaveBeenCalledWith('保存失败')
  })

  it('shows the theme picker on the personalization tab', async () => {
    const wrapper = mountSettings()
    await openTab(wrapper, 1)
    expect(wrapper.text()).toContain('主题外观')
    expect(wrapper.findComponent(ThemePicker).exists()).toBe(true)
  })

  it('loads the stored model settings into the 模型 tab', async () => {
    const wrapper = mountSettings()
    await openTab(wrapper, 2)

    expect(wrapper.text()).toContain('接口地址')
    expect(wrapper.text()).toContain('已设置')
    expect(wrapper.find('input[placeholder="https://api.example.com/v1"]').element.value)
      .toBe('https://api.example.com/v1')
    expect(wrapper.find('input[placeholder="例如 deepseek-chat"]').element.value).toBe('deepseek-chat')
    // The API key itself is never returned by GET /api/settings, so the field starts empty.
    expect(wrapper.find('[data-testid="settings-api-key"] input').element.value).toBe('')
  })

  it('saves a new API key without echoing it back, and can clear it', async () => {
    const wrapper = mountSettings()
    await openTab(wrapper, 2)

    const keyInput = wrapper.find('[data-testid="settings-api-key"] input')
    await keyInput.setValue('sk-secret-value')
    await keyInput.trigger('blur')
    await flushPromises()

    expect(mocks.save).toHaveBeenCalledWith({ model: { apiKey: 'sk-secret-value' } })
    expect(wrapper.find('[data-testid="settings-api-key"] input').element.value).toBe('')
    expect(wrapper.html()).not.toContain('sk-secret-value')

    mocks.save.mockClear()
    await wrapper.find('[data-testid="settings-api-key-clear"]').trigger('click')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ model: { apiKey: '' } })
  })

  it('saves model fields and per-feature model ids', async () => {
    const wrapper = mountSettings()
    await openTab(wrapper, 2)

    const modelInput = wrapper.find('input[placeholder="例如 deepseek-chat"]')
    await modelInput.setValue('qwen-max')
    await modelInput.trigger('blur')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ model: { model: 'qwen-max' } })

    mocks.save.mockClear()
    const explainInput = wrapper.find('[data-testid="settings-feature-explain"] input')
    await explainInput.setValue('deepseek-chat')
    await explainInput.trigger('blur')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ model: { features: { explain: 'deepseek-chat' } } })
  })

  it('toggles capability switches through /api/settings', async () => {
    const wrapper = mountSettings()
    await openTab(wrapper, 2)

    const switches = wrapper.findAllComponents(NSwitch)
    expect(switches).toHaveLength(3)
    expect(wrapper.text()).toContain('关闭后只发送页面文字，不再发送页面截图')
    expect(wrapper.text()).toContain('关闭后提问只发一次请求，并把附近页面的文字直接附上')
    expect(wrapper.text()).toContain('关闭后不压缩历史，只保留最近完整的对话轮次')

    switches[0].vm.$emit('update:value', false)
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ capabilities: { imageInput: false } })

    mocks.save.mockClear()
    switches[1].vm.$emit('update:value', false)
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({ capabilities: { toolCalls: false } })

    mocks.save.mockClear()
    switches[2].vm.$emit('update:value', false)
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
