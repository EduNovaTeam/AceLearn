// 「设置 → 对话」：提问附带的课件上下文范围（聚焦页之前、之后各几页）、每个问题最多几张截图、几条引用。
// 取值范围与默认值同服务端 src/lib/settings.ts 的 CHAT_LIMITS / DEFAULT_CHAT_SETTINGS（tests/server/settings.test.ts 校验一致）；
// 本文件不依赖其它模块，服务端测试直接导入它。

export const CHAT_LIMITS = {
  contextPages: { min: 0, max: 20 },
  screenshots: { min: 1, max: 10 },
  quotes: { min: 1, max: 20 },
}

export const DEFAULT_CHAT_SETTINGS = { pagesBefore: 5, pagesAfter: 5, imagesBefore: 0, imagesAfter: 0, maxScreenshots: 3, maxQuotes: 4 }

/** 讲解本页固定带聚焦页前后各 5 页（不受「设置 → 对话」影响）。 */
export const EXPLAIN_CONTEXT_PAGES = { before: 5, after: 5 }

/** 当前的对话设置（服务端已校验并补齐；设置还没载入时用默认值）。 */
export function chatSettings(settings) {
  const chat = { ...DEFAULT_CHAT_SETTINGS, ...settings?.chat }
  chat.imagesBefore = Number.isInteger(chat.imagesBefore) && chat.imagesBefore >= 0 ? Math.min(chat.imagesBefore, chat.pagesBefore) : 0
  chat.imagesAfter = Number.isInteger(chat.imagesAfter) && chat.imagesAfter >= 0 ? Math.min(chat.imagesAfter, chat.pagesAfter) : 0
  return chat
}
