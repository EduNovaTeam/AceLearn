// jsdom 缺少的浏览器能力：ResizeObserver / matchMedia（Naive UI 与分栏）、Element#scrollTo（对话栏把新回答滚到顶部）。

if (typeof window !== 'undefined') {
  if (!window.ResizeObserver) {
    window.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  if (!window.matchMedia) {
    window.matchMedia = (query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return false },
    })
  }
  if (!Element.prototype.scrollTo) {
    Element.prototype.scrollTo = function scrollTo(options) {
      if (options && typeof options === 'object' && typeof options.top === 'number') this.scrollTop = options.top
    }
  }
}
