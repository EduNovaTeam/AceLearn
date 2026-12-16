import * as pdfjs from 'pdfjs-dist'
import { t } from '@/i18n/Index.js'
import { DocumentOpenError } from '../learning/sessions.js'

pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs'

export const pdfOptions = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/',
  enableXfa: true,
}

export async function loadPdf(blob, requestPassword, fileName = blob.name) {
  if (blob.size === 0) throw new DocumentOpenError(t('pdfPassword.empty'))
  const data = await blob.arrayBuffer()
  const task = pdfjs.getDocument({ data, ...pdfOptions })
  let cancelled = false
  if (requestPassword) {
    task.onPassword = (updatePassword, reason) => {
      requestPassword({
        fileName,
        incorrect: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD,
        respond(password) {
          // Reject this challenge on cancel. pdf.js then settles task.promise; destroying first can strand it.
          cancelled = password === null
          updatePassword(cancelled ? new Error() : password)
        },
      })
    }
  }
  try {
    return await task.promise
  } catch {
    await task.destroy()
    if (cancelled) return null
    throw new DocumentOpenError(t('pdfPassword.openFailed'))
  }
}

export class PdfMaterials {
  constructor(pdf) {
    this.pdf = pdf
    this.texts = new Map()
    this.images = new Map()
  }

  async text(pageNumber, signal) {
    signal.throwIfAborted()
    if (this.texts.has(pageNumber)) return this.texts.get(pageNumber)
    const page = await this.pdf.getPage(pageNumber)
    const content = await page.getTextContent()
    signal.throwIfAborted()
    const text = content.items.map(item => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '')).join('')
    this.texts.set(pageNumber, text)
    return text
  }

  async material(pageNumber, signal, withImage = true) {
    const text = await this.text(pageNumber, signal)
    if (!withImage) return { pageNumber, text }
    let image = this.images.get(pageNumber)
    if (!image) {
      const page = await this.pdf.getPage(pageNumber)
      signal.throwIfAborted()
      const original = page.getViewport({ scale: 1 })
      const scale = Math.min(2, 1800 / Math.max(original.width, original.height))
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      const task = page.render({ canvas, viewport })
      const abort = () => task.cancel()
      signal.addEventListener('abort', abort, { once: true })
      try {
        await task.promise
        signal.throwIfAborted()
        image = canvas.toDataURL('image/jpeg', 0.9)
        this.images.set(pageNumber, image)
        if (this.images.size > 3) this.images.delete(this.images.keys().next().value)
      } finally {
        signal.removeEventListener('abort', abort)
        canvas.width = 0
        canvas.height = 0
        page.cleanup()
      }
    }
    signal.throwIfAborted()
    return { pageNumber, text, image }
  }

  destroy() {
    this.texts.clear()
    this.images.clear()
    return this.pdf.loadingTask.destroy()
  }
}
