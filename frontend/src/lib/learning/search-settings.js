// 「设置 → 搜索」：联网搜索总开关、服务的尝试顺序（从上到下回退）、每次返回的条数与各服务的 API Key。
// 取值范围与默认值同服务端 src/lib/settings.ts 的 SEARCH_* / DEFAULT_SEARCH_SETTINGS
// （tests/server/settings.test.ts 校验一致）；本文件不依赖其它模块，服务端测试直接导入它。

export const SEARCH_PROVIDERS = ['bocha', 'tavily', 'brave', 'exa', 'deepseek']

export const SEARCH_MAX_RESULTS = { min: 1, max: 10 }

export const DEFAULT_SEARCH_SETTINGS = {
  enabled: false,
  order: [...SEARCH_PROVIDERS],
  maxResults: 5,
  keys: { bocha: '', tavily: '', brave: '', exa: '', deepseek: '' },
}

/** 当前的搜索设置（服务端已校验并补齐；设置还没载入时用默认值）。 */
export function searchSettings(settings) {
  return settings?.search ?? DEFAULT_SEARCH_SETTINGS
}

/** `order` with `provider` moved to position `to` (the list a drag-and-drop or a move button produces). */
export function moveProvider(order, provider, to) {
  const next = order.filter(id => id !== provider)
  next.splice(Math.max(0, Math.min(to, next.length)), 0, provider)
  return next
}
