// 浏览器内置翻译（Chrome 138+ / Edge 148+ 桌面版的 Translator 与 LanguageDetector API）：只在模型翻译失败时兜底，
// 在本机运行、不经服务端，也不写入译文缓存。浏览器不支持、语言对不可用，或语言包需要下载而当前没有
// 用户手势时抛错，由调用方显示原来的失败原因。
import { AUTO_SOURCE, builtinLanguage } from './languages.js'

const api = name => globalThis[name]

async function detect(sample) {
  const LanguageDetector = api('LanguageDetector')
  if (!LanguageDetector) throw new Error('language detection unavailable')
  const detector = await LanguageDetector.create()
  try {
    const [best] = await detector.detect(sample)
    if (!best || best.detectedLanguage === 'und') throw new Error('language not detected')
    return best.detectedLanguage
  } finally {
    detector.destroy?.()
  }
}

/**
 * @param {string[]} texts
 * @param {{ source: string, target: string, signal?: AbortSignal }} options source 为 'auto' 时先识别语言
 * @returns {Promise<string[]>}
 */
export async function builtinTranslate(texts, { source, target, signal }) {
  const Translator = api('Translator')
  if (!Translator) throw new Error('built-in translation unavailable')
  const from = source === AUTO_SOURCE ? await detect(texts.join('\n').slice(0, 2000)) : builtinLanguage(source)
  const to = builtinLanguage(target)
  if (from === to) return [...texts]
  if (await Translator.availability({ sourceLanguage: from, targetLanguage: to }) === 'unavailable') {
    throw new Error('language pair unavailable')
  }
  const translator = await Translator.create({ sourceLanguage: from, targetLanguage: to, signal })
  try {
    const result = []
    for (const text of texts) result.push(await translator.translate(text, { signal }))
    return result
  } finally {
    translator.destroy?.()
  }
}
