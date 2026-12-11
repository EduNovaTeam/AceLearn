/** Renderer-ready inbox: serialize OS opens, retain notifications during a drain, and acknowledge each result. */
export function nativeDocumentInbox({ list, read, acknowledge, open, onError }) {
  let disposed = false
  let running = null
  let requested = false
  const completed = new Set()

  async function consume() {
    let received = false
    do {
      requested = false
      const documents = await list()
      received ||= documents.length > 0
      for (const document of documents) {
        if (disposed) return received
        if (!completed.has(document.id)) {
          try {
            const blob = await read(document)
            if (disposed) return received
            await open(blob, document)
          } catch (cause) {
            onError(cause, document)
          }
          if (disposed) return received
          completed.add(document.id)
        }
        try {
          await acknowledge(document.id)
          completed.delete(document.id)
        } catch (cause) {
          // A later notification may retry the acknowledgement, but must not create this session twice.
          onError(cause, document)
        }
      }
    } while (requested && !disposed)
    return received
  }

  return {
    drain() {
      if (disposed) return Promise.resolve(false)
      requested = true
      if (!running) running = consume().finally(() => { running = null })
      return running
    },
    dispose() { disposed = true },
  }
}
