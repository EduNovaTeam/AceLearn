import { onBeforeUnmount, shallowReactive } from 'vue'
import { useMessage } from 'naive-ui'
import { t } from '@/i18n/Index.js'
import { resolveDestination, webLink } from '@/lib/pdf/navigation.js'

/** One link service per preview, shared by the outline and the lazily attached PDF.js pages.
 * PDF history belongs to this document, not to Vue Router or the operating system. */
export function usePdfReader(pdf, { position, visit, jump, find }) {
  const message = useMessage()
  const back = [], forward = []
  let generation = 0, disposed = false, fields
  const reader = shallowReactive({
    outline: [], labels: [], attachments: [], layers: null, visibility: new Map(), layerVersion: 0,
    canBack: false, canForward: false, forms: false,
    navigate, activate, download, saveForm, toggleLayer, history,
    fields: () => fields ??= pdf.getFieldObjects().catch(() => null),
    cancel() { ++generation },
    linkService: {
      getDestinationHash: () => '#', getAnchorUrl: () => '#',
      goToDestination: dest => navigate({ dest }),
      executeNamedAction: action => activate({ action }),
      executeSetOCGState: setOCGState => activate({ setOCGState }),
      getAttachmentContent: attachmentContent,
      addLinkAttributes(link, url) {
        const href = webLink(url)
        if (!href) return
        link.href = href
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.dataset.tooltip = href
        link.ariaLabel = href
      },
    },
    downloadManager: { openOrDownloadData: saveBytes },
  })
  onBeforeUnmount(() => { disposed = true; ++generation })

  // Optional catalog entries fail independently: a broken outline must not hide the document.
  reader.layerPromise = pdf.getOptionalContentConfig().then(config => {
    reader.layers = config
    reader.visibility = visibility(config)
    return config
  })
  void pdf.getPageLabels().then(labels => { if (labels?.some((v, i) => v && v !== String(i + 1))) reader.labels = labels }).catch(() => {})
  void pdf.getOutline().then(items => { reader.outline = items ?? [] }).catch(() => {})
  void pdf.getAttachments().then(files => {
    if (files) reader.attachments = Array.from(files, ([id, file]) => ({ id, ...file }))
  }).catch(() => {})
  void pdf.getMetadata().then(({ info }) => { reader.forms = !!(info.IsAcroFormPresent || pdf.isPureXfa) }).catch(() => {})

  function push(stack, entry) {
    stack.push(entry)
    if (stack.length > 100) stack.shift()
  }
  function updateHistory() {
    reader.canBack = !!back.length
    reader.canForward = !!forward.length
  }
  function history(direction) {
    const from = direction < 0 ? back : forward
    if (!from.length || disposed) return
    ++generation
    push(direction < 0 ? forward : back, position())
    void visit(from.pop())
    updateHistory()
  }
  function warn(key) { if (!disposed) message.warning(t(key)) }

  async function navigate({ dest, page }, initial = false) {
    const request = ++generation
    let resolved
    if (dest != null) {
      try { resolved = await resolveDestination(pdf, dest) } catch { /* Invalid indirect reference. */ }
      if (disposed || generation !== request) return
      if (!resolved) {
        if (!initial) warn('pdf.badDestination')
        return
      }
    } else if (!Number.isInteger(page) || page < 1 || page > pdf.numPages) return
    const source = position()
    if (!source) return
    if (!initial) {
      push(back, source)
      forward.length = 0
      updateHistory()
    }
    await visit(resolved ? { resolved } : { page })
  }

  function activate(item) {
    if (disposed) return
    if (item.dest != null) return navigate(item)
    if (item.url) {
      const href = webLink(item.url)
      if (href) window.open(href, '_blank', 'noopener,noreferrer')
      else warn('pdf.unsupported')
      return
    }
    if (item.attachment) return download({ ...item.attachment, id: item.attachmentId })
    if (item.setOCGState) {
      reader.layers.setOCGState(item.setOCGState)
      refreshLayers()
      return
    }
    switch (item.action) {
      case 'GoBack': return history(-1)
      case 'GoForward': return history(1)
      case 'NextPage': return navigate({ page: position().page + 1 })
      case 'PrevPage': return navigate({ page: position().page - 1 })
      case 'FirstPage': return navigate({ page: 1 })
      case 'LastPage': return navigate({ page: pdf.numPages })
      case 'GoToPage': return jump()
      case 'Find': return find()
      default: warn('pdf.unsupported')
    }
  }

  function visibility(config) {
    return new Map(Array.from(config, ([id, group]) => [id, group.visible]))
  }
  function refreshLayers() {
    // Radio groups may turn a different layer off, so refresh the whole visibility snapshot.
    reader.visibility = visibility(reader.layers)
    ++reader.layerVersion
  }
  function toggleLayer(id, visible) {
    reader.layers.setVisibility(id, visible)
    refreshLayers()
  }
  async function attachmentContent(id) {
    if (!id || disposed) return null
    try { return await pdf.getAttachmentContent(id) } catch { return null }
  }
  async function download(file) {
    const bytes = file.content ?? await attachmentContent(file.id)
    if (bytes) saveBytes(bytes, file.filename)
    else warn('pdf.fileError')
  }
  async function saveForm(name) {
    try { saveBytes(await pdf.saveDocument(), `${name.replace(/\.pdf$/i, '')}-filled.pdf`) }
    catch { warn('pdf.fileError') }
  }
  // Only an explicit user action can download a copy. Never launch attachments or write to the source path.
  function saveBytes(bytes, filename) {
    if (disposed) return
    const a = document.createElement('a')
    a.download = filename.split(/[/\\]/).pop() || 'attachment'
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10000)
  }
  return reader
}
