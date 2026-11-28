// Aspect ratio (height / width) of every PDF page, for laying out the whole lecture
// before any page is rendered. Reads page metadata only; nothing is rasterised.
export async function pdfPageRatios(pdf, concurrency = 8) {
  const ratios = new Array(pdf.numPages)
  let next = 1
  async function worker() {
    while (next <= pdf.numPages) {
      const number = next++
      const viewport = (await pdf.getPage(number)).getViewport({ scale: 1 })
      ratios[number - 1] = viewport.height / viewport.width
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, pdf.numPages) }, worker))
  return ratios
}
