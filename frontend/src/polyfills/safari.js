const globalScope = typeof globalThis !== 'undefined' ? globalThis : window

if (typeof Promise !== 'undefined' && !Promise.prototype.finally) {
  Promise.prototype.finally = function (onFinally) {
    const callback = typeof onFinally === 'function' ? onFinally : () => onFinally
    return this.then(
      (value) => Promise.resolve(callback()).then(() => value),
      (reason) => Promise.resolve(callback()).then(() => {
        throw reason
      }),
    )
  }
}

if (!Array.prototype.at) {
  Object.defineProperty(Array.prototype, 'at', {
    configurable: true,
    writable: true,
    value(index) {
      const length = this.length >>> 0
      let relativeIndex = Number(index) || 0
      if (relativeIndex < 0) relativeIndex += length
      if (relativeIndex < 0 || relativeIndex >= length) return undefined
      return this[relativeIndex]
    },
  })
}

if (globalScope.crypto && !globalScope.crypto.randomUUID) {
  try {
    Object.defineProperty(globalScope.crypto, 'randomUUID', {
      configurable: true,
      value() {
        const bytes = new Uint8Array(16)
        globalScope.crypto.getRandomValues(bytes)
        bytes[6] = (bytes[6] & 0x0f) | 0x40
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
        return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`
      },
    })
  } catch {
    // Some Safari builds expose crypto as a non-extensible host object.
  }
}
