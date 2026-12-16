// 浏览器内置翻译（Chrome 138+ / Edge 148+ 桌面版的 Translator 与 LanguageDetector API）：只在模型翻译失败时兜底，
// 在本机运行、不经服务端，也不写入译文缓存。无法识别或不支持的块留给用户重试。
import { AUTO_SOURCE, builtinLanguage } from './languages.js'

const api = name => globalThis[name]

/**
 * @param {string[]} texts
 * @param {{ source: string, target: string, signal?: AbortSignal }} options source 为 'auto' 时逐块识别语言
 * @returns {Promise<Array<string|null>>}
 */
export async function builtinTranslate(texts, { source, target, signal }) {
  signal?.throwIfAborted()
  const Translator = api('Translator')
  if (!Translator) throw new Error('built-in translation unavailable')
  const detector = source === AUTO_SOURCE ? await api('LanguageDetector')?.create({ signal }) : null
  if (source === AUTO_SOURCE && !detector) throw new Error('language detection unavailable')
  const to = builtinLanguage(target)
  const pairs = new Map()
  const result = Array(texts.length).fill(null)
  try {
    for (const [index, text] of texts.entries()) {
      signal?.throwIfAborted()
      try {
        const from = detector ? (await detector.detect(text, { signal }))[0]?.detectedLanguage : builtinLanguage(source)
        signal?.throwIfAborted()
        if (!from || from === 'und') continue
        if (from === to) {
          result[index] = text
          continue
        }
        if (!pairs.has(from)) {
          const options = { sourceLanguage: from, targetLanguage: to }
          // A failed language-pack download must not be retried for every following cell in a table.
          pairs.set(from, null)
          if (await Translator.availability(options) === 'unavailable') continue
          signal?.throwIfAborted()
          pairs.set(from, await Translator.create({ ...options, signal }))
          signal?.throwIfAborted()
        }
        const translator = pairs.get(from)
        if (translator) result[index] = await translator.translate(text, { signal })
      } catch (error) {
        // Detection and translation can fail for just one block. The null slot stays retryable.
        signal?.throwIfAborted()
        if (error?.name === 'AbortError') throw error
      }
    }
    signal?.throwIfAborted()
    return result
  } finally {
    detector?.destroy?.()
    for (const translator of pairs.values()) translator?.destroy?.()
  }
}
