// 「设置 → 阅读」：学习区显示哪些栏、Markdown 文档按几级标题划分；「设置 → 通用」的启动时恢复上次的会话；
// 「设置 → 个性化」的课件使用主题配色。
// 取值范围与默认值同服务端 src/lib/settings.ts 的 MARKDOWN_HEADING_DEPTH / DEFAULT_READING_SETTINGS
// （tests/server/settings.test.ts 校验一致）；本文件不依赖其它模块，服务端测试直接导入它。

export const MARKDOWN_HEADING_DEPTH = { min: 1, max: 6 }

export const DEFAULT_READING_SETTINGS = {
  showExplanation: true, showChat: true, markdownHeadingDepth: 3, restoreLastSession: false, themedDocuments: false,
}

/** 当前的阅读设置（服务端已校验并补齐；设置还没载入时用默认值）。 */
export function readingSettings(settings) {
  return settings?.reading ?? DEFAULT_READING_SETTINGS
}
