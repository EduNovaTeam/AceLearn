// 「一键翻译」的语言与设置。语言代码与服务端 src/server/learning/languages.ts 是同一组
// （tests/server/translation.test.ts 检查）；界面上的语言名按界面语言用 Intl.DisplayNames 显示。
// 本文件不引用其它模块：根目录的服务端测试直接导入它。

/** 可选的语言；中文按书写系统区分简体（zh-Hans）与繁体（zh-Hant）。 */
export const TRANSLATION_LANGUAGES = [
  'zh-Hans', 'zh-Hant', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'uk', 'pl', 'nl', 'tr', 'ar', 'hi', 'th', 'vi', 'id',
]
/** 源语言「自动检测」与目标语言「系统语言」。 */
export const AUTO_SOURCE = 'auto'
// Keep the existing on-disk/API value so older profiles continue to follow the system.
export const SYSTEM_TARGET = 'browser'

/** @typedef {{ showOriginal: boolean, sourceLanguage: string, targetLanguage: string }} TranslationSettings */

/** 未保存过设置时的默认值：原文与译文两列对照，自动检测源语言，翻译成系统语言。 */
export const DEFAULT_TRANSLATION = Object.freeze({ showOriginal: true, sourceLanguage: AUTO_SOURCE, targetLanguage: SYSTEM_TARGET })

const isLanguage = value => TRANSLATION_LANGUAGES.includes(value)

/** 规整一份（可能缺失或来自旧数据的）翻译设置。 @returns {TranslationSettings} */
export function translationSettings(value) {
  return {
    showOriginal: typeof value?.showOriginal === 'boolean' ? value.showOriginal : DEFAULT_TRANSLATION.showOriginal,
    sourceLanguage: isLanguage(value?.sourceLanguage) ? value.sourceLanguage : AUTO_SOURCE,
    targetLanguage: isLanguage(value?.targetLanguage) ? value.targetLanguage : SYSTEM_TARGET,
  }
}

/** 一个 BCP 47 语言标签对应的可选语言，没有对应时为 null（zh-TW / zh-HK / zh-MO / zh-Hant-* 为繁体）。 */
export function matchLanguage(tag) {
  const lower = String(tag || '').replace(/[.@].*$/, '').replaceAll('_', '-').toLowerCase()
  if (/^zh(?:-|$)/.test(lower)) return /-(?:hant|tw|hk|mo)(?:-|$)/.test(lower) ? 'zh-Hant' : 'zh-Hans'
  const primary = lower.split('-')[0]
  return isLanguage(primary) ? primary : null
}

/** 桌面端按操作系统的语言优先级选择；独立浏览器版只能使用浏览器提供的语言列表。 */
export function systemLanguage(tags = globalThis.window?.deckrush?.systemLanguages) {
  tags ??= globalThis.navigator?.languages?.length ? navigator.languages : [globalThis.navigator?.language]
  for (const tag of tags) {
    const code = matchLanguage(tag)
    if (code) return code
  }
  return 'en'
}

/** 设置里的目标语言（「系统语言」解析为具体语言）。 */
export function targetLanguage(settings, tags) {
  return settings.targetLanguage === SYSTEM_TARGET ? systemLanguage(tags) : settings.targetLanguage
}

/** 语言在界面语言 `uiLocale` 下的名称；运行环境不支持 Intl.DisplayNames 时用代码。 */
export function languageName(code, uiLocale) {
  try {
    return new Intl.DisplayNames([uiLocale], { type: 'language', fallback: 'code' }).of(code) ?? code
  } catch {
    return code
  }
}

const LETTER = /\p{L}/gu
const HAN = /\p{Script=Han}/u
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const HANGUL = /\p{Script=Hangul}/u

/** 文字数：任何书写系统的字母与汉字（数字、符号、公式不算）。 */
export function letterCount(text) {
  return (String(text ?? '').match(LETTER) ?? []).length
}

/**
 * 没有文字（编号、公式、符号）的不翻译。汉字本身不能区分简繁与日语：未明确同为中文同一书写系统时，
 * 交给翻译引擎判断。即使指定相同的源与目标语言，夹杂其它文字的块也可能需要翻译。
 */
export function needsTranslation(text, target, source = AUTO_SOURCE) {
  const letters = String(text ?? '').match(LETTER) ?? []
  if (!letters.length) return false
  if (target === 'zh-Hans' || target === 'zh-Hant') return source !== target || !letters.every(char => HAN.test(char))
  if (target === 'ja') return !(letters.some(char => KANA.test(char)) && letters.every(char => KANA.test(char) || HAN.test(char)))
  if (target === 'ko') return !letters.every(char => HANGUL.test(char))
  return true
}

/** 课件可翻译的最低文字量：抽查页面平均每页至少这么多字，且合计不少于 MIN_TOTAL_LETTERS。 */
export const MIN_LETTERS_PER_PAGE = 8
export const MIN_TOTAL_LETTERS = 20

/** `letters`：抽查的每一页的文字数。 */
export function enoughText(letters) {
  if (!letters.length) return false
  const total = letters.reduce((sum, count) => sum + count, 0)
  return total >= MIN_TOTAL_LETTERS && total / letters.length >= MIN_LETTERS_PER_PAGE
}

/** Chrome 内置 Translator / LanguageDetector 使用的代码（简体中文为 zh）。 */
export function builtinLanguage(code) {
  return code === 'zh-Hans' ? 'zh' : code
}
