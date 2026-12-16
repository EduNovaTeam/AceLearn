// 新版本提示：桌面版（Electron）启动时由主进程向 GitHub 查一次最新正式版本，经 preload 暴露的
// window.deckrush.checkForUpdate 取结果；普通浏览器（开发模式）里没有这座桥，不提示。只在新建对话页右上角显示。

let pending = null
let dismissed = false

/**
 * 启动时检查的结果：有新版本时为 `{ version, url }`，否则为 null。整个页面生命周期只向主进程要一次。
 * @returns {Promise<{ version: string, url: string } | null>}
 */
export function availableUpdate() {
  if (!pending) {
    const bridge = typeof window === 'undefined' ? null : window.deckrush
    pending = typeof bridge?.checkForUpdate === 'function'
      ? Promise.resolve().then(() => bridge.checkForUpdate()).then(update => update ?? null, () => null)
      : Promise.resolve(null)
  }
  return pending
}

/** Suppress remounts immediately; the main process also suppresses full reloads until the next launch. */
export async function dismissUpdate() {
  dismissed = true
  try {
    await window.deckrush.dismissUpdate()
  } catch {
    // Leave the action available if the main process did not acknowledge it.
    dismissed = false
  }
  return dismissed
}

export function updateDismissed() {
  return dismissed
}
