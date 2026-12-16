import { beforeEach, describe, expect, it } from 'vitest'
import { locale } from '@/i18n/Index.js'
import { errorText } from '@/api/http.js'

// jsdom reports navigator.language = en-US, so start every case from the Chinese interface.
beforeEach(() => { locale.value = 'zh-CN' })

describe('server error text at the API boundary', () => {
  it('keeps the server wording in Chinese and translates known messages in English', () => {
    expect(errorText({ ok: false, error: '请求格式错误' }, 'x')).toBe('请求格式错误')
    locale.value = 'en'
    expect(errorText({ ok: false, error: '请求格式错误' }, 'x')).toBe('Invalid request format.')
    expect(errorText('会话不存在或已被删除。', 'x')).toBe('The session does not exist or has been deleted.')
    expect(errorText({ ok: false, error: '服务端 模型 配置无效。' }, 'x')).toBe('Server setting 模型 is invalid.')
  })

  it('translates validation details without dropping field paths or unknown server diagnostics', () => {
    const error = '设置无效：models.1.name：模型名称不能超过 40 个字符。'
    expect(errorText({ error }, 'x')).toBe(error)
    locale.value = 'en'
    expect(errorText({ error }, 'x')).toBe('Invalid settings: models.1.name: Model names cannot exceed 40 characters.')
    expect(errorText('设置无效：字段不正确。', 'x')).toBe('Invalid settings: Invalid field.')
    expect(errorText('设置无效：models.0：Unrecognized key: "model2"', 'x'))
      .toBe('Invalid settings: models.0: Unrecognized key: "model2"')
    expect(errorText('请求无效：当前页码无效。', 'x')).toBe('Invalid request: Invalid current page number.')
  })

  it('passes unknown text through and falls back only when the envelope has none', () => {
    locale.value = 'en'
    expect(errorText({ ok: false, error: '某个新的错误' }, 'fallback')).toBe('某个新的错误')
    expect(errorText({ ok: false }, 'fallback')).toBe('fallback')
    expect(errorText({ ok: false, error: 'database_unavailable', message: '某个新的错误' }, 'x')).toBe('某个新的错误')
  })
})
