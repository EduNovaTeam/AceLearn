// 对话输入框的「截图」：桌面版（Electron）经 preload 暴露的 window.deckrush.captureRegion，由主进程按屏幕像素
// 原样截取学习区里框选的一块；普通浏览器（开发模式）里没有这座桥，不提供截图。
// 本文件不依赖其它模块：服务端测试直接导入它，校验张数上限与服务端一致。

/** 每个问题最多附带的截图张数（服务端 MAX_QUESTION_SCREENSHOTS）。 */
export const MAX_SCREENSHOTS = 3
/** 小于这个尺寸（CSS 像素）的框视为误点。 */
export const MIN_SELECTION = 12

/**
 * 桌面版的截图能力：`(rect) => Promise<{ mediaType, data: Uint8Array }>`，rect 为视口 CSS 像素；浏览器里为 null。
 * @returns {((rect: { x: number, y: number, width: number, height: number }) => Promise<{ mediaType: string, data: Uint8Array }>)|null}
 */
export function desktopCapture() {
  const bridge = typeof window === 'undefined' ? null : window.deckrush
  return typeof bridge?.captureRegion === 'function' ? rect => bridge.captureRegion(rect) : null
}

/**
 * 提问所用模型是否开启了图片输入（与服务端 SettingsStore.resolve 一致：选中的模型行没填接口地址或模型 id 时回退默认行）。
 * 还没有任何可用模型时按选中的行判断（发送时会提示先配置模型）。
 */
export function questionAcceptsImages(settings) {
  const models = settings?.models ?? []
  const usable = row => Boolean(row?.baseUrl?.trim() && row?.model?.trim())
  const selected = models.find(row => row.id === settings?.features?.question)
  const fallback = models.find(row => row.id === 'default') ?? models[0]
  const row = usable(selected) ? selected : usable(fallback) ? fallback : selected ?? fallback
  return row?.imageInput !== false
}
