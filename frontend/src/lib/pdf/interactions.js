import { AnnotationLayer, AnnotationType, XfaLayer } from 'pdfjs-dist'
import { t } from '@/i18n/Index.js'

/** Attach markup to a visible page only. Keep the DOM across canvas repaints: replacing it
 * would drop field focus, close comments and restart media. PDF.js owns the layer's children. */
export function pageInteractions({ pdf, page, reader, original }) {
  const div = document.createElement('div')
  const canvases = new Map()
  let layer, mounting, disposed = false

  async function mount(container, display) {
    const viewport = display.clone({ dontFlip: true })
    if (page.isPureXfa) {
      const xfaHtml = await page.getXfa()
      if (disposed || !xfaHtml) return
      XfaLayer.render({ div, viewport, xfaHtml, annotationStorage: pdf.annotationStorage, linkService: reader.linkService })
      if (original) {
        div.dataset.quoteRoot = ''
        div.dataset.quoteKind = 'page'
        div.dataset.quotePage = String(page.pageNumber)
      } else div.inert = true
    } else {
      const data = await page.getAnnotations()
      // The right column has the same links but must not duplicate form IDs, radio groups or media.
      const annotations = original ? data : data.filter(a => a.annotationType === AnnotationType.LINK && !a.resetForm)
      if (disposed || !annotations.length) return
      const fields = annotations.some(a => a.annotationType === AnnotationType.WIDGET || a.resetForm) ? await reader.fields() : null
      if (disposed) return
      div.className = 'annotationLayer'
      div.dataset.previewControl = ''
      layer = new AnnotationLayer({
        div, page, viewport, linkService: reader.linkService,
        annotationStorage: pdf.annotationStorage, annotationCanvasMap: canvases,
      })
      await layer.render({
        annotations, fieldObjects: fields, imageResourcesPath: '/pdfjs/images/', downloadManager: reader.downloadManager,
        renderForms: original, enableScripting: false, enableAnnotationEditing: false, optionalContentConfig: reader.layers,
      })
      if (disposed) return
      for (const el of div.querySelectorAll('[title]')) {
        el.dataset.tooltip = el.title
        el.removeAttribute('title')
      }
      for (const link of div.querySelectorAll('a[href]')) {
        if (!link.ariaLabel) link.ariaLabel = link.dataset.tooltip || link.parentElement.dataset.tooltip || t('pdf.follow')
        if (!original) link.removeAttribute('id')
      }
      for (const field of div.querySelectorAll('input, textarea, select')) {
        field.autocomplete = 'off'
        if (!field.ariaLabel) field.ariaLabel = field.parentElement.dataset.tooltip || field.name
      }
    }
    container.append(div)
  }

  return {
    canvases,
    async render(container, display) {
      if (!mounting) return mounting = mount(container, display)
      await mounting
      if (disposed) return
      const viewport = display.clone({ dontFlip: true })
      if (page.isPureXfa) XfaLayer.update({ div, viewport })
      else layer?.update({ viewport, optionalContentConfig: reader.layers })
    },
    destroy() {
      disposed = true
      layer?.destroy()
      canvases.clear()
      div.remove()
    },
  }
}
