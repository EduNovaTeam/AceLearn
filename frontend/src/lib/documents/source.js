// 课件来源：桌面版（Electron）经 preload 暴露的 window.deckrush.filePath 拿到文件在磁盘上的路径，服务端只记录路径、
// 打开会话时读原文件，不复制；普通浏览器（开发模式）里拿不到路径，把文件内容交给服务端存一份。

/**
 * @param {File} file
 * @returns {{ path: string } | { blob: Blob }}
 */
export function documentSource(file) {
  const bridge = typeof window === 'undefined' ? null : window.deckrush
  const path = typeof bridge?.filePath === 'function' ? bridge.filePath(file) : ''
  return path ? { path } : { blob: file }
}
