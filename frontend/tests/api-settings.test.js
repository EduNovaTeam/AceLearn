import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { http } from '@/api/http.js'
import { apiGetSettings, apiUpdateSettings } from '@/api/settings.js'
import { locale } from '@/i18n/Index.js'

const settings = {
  theme: 'rose-pine-dawn',
  language: 'zh-CN',
  models: [{
    id: 'default',
    name: '',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-local',
    model: 'deepseek-chat',
    contextWindowTokens: 131072,
    reasoningEffort: 'none',
    imageInput: true,
    toolCalls: true,
  }],
  features: { explain: 'default', question: 'default', compaction: 'default' },
  capabilities: { contextCompaction: true },
}

beforeEach(() => { locale.value = 'zh-CN' })
afterEach(() => { vi.restoreAllMocks() })

describe('settings API', () => {
  it('loads the public settings envelope', async () => {
    const get = vi.spyOn(http, 'get').mockResolvedValue({ status: 200, data: { ok: true, settings } })
    await expect(apiGetSettings()).resolves.toEqual({ ok: true, settings })
    expect(get).toHaveBeenCalledWith('/api/settings', expect.objectContaining({ validateStatus: expect.any(Function) }))
  })

  it('sends a partial patch and returns the stored settings', async () => {
    const put = vi.spyOn(http, 'put').mockResolvedValue({ status: 200, data: { ok: true, settings } })
    const patch = { model: { apiKey: 'sk-new' } }
    await expect(apiUpdateSettings(patch)).resolves.toEqual({ ok: true, settings })
    expect(put).toHaveBeenCalledWith('/api/settings', patch, expect.objectContaining({ validateStatus: expect.any(Function) }))
  })

  it('surfaces the server validation message', async () => {
    vi.spyOn(http, 'put').mockResolvedValue({ status: 400, data: { ok: false, error: '设置无效：model.baseUrl' } })
    const result = await apiUpdateSettings({ model: { baseUrl: 'ftp://x' } })
    expect(result.ok).toBe(false)
    expect(result.status).toBe(400)
    expect(result.error).toBe('设置无效：model.baseUrl')
  })

  it('reports a network failure with the localized fallback', async () => {
    vi.spyOn(http, 'get').mockRejectedValue(new Error('Network Error'))
    const result = await apiGetSettings()
    expect(result).toMatchObject({ ok: false, status: 0 })
    expect(result.error).toBe('读取设置失败，请稍后重试')
  })
})
