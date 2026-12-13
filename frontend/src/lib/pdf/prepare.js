const PAGE_TEXT_LIMIT = 8000
const NEARBY_IMAGE_LIMIT = 3

/**
 * 准备本轮页面材料：当前页（文字 + 截图）＋ 当前页之前 `range.before` 页、之后 `range.after` 页的文字
 * （讲解固定前后 5 页，提问按「设置 → 对话」的课件上下文范围）。
 * 提问只需要文字（放进 read_pages 让 agent 按需读取）；
 * 讲解对没有文字层的临近页补截图，最多 3 张，整次总张数由服务端按 MODEL_MAX_IMAGES 再收口。
 *
 * @param {{ text(pageNumber: number, signal: AbortSignal): Promise<string>,
 *   material(pageNumber: number, signal: AbortSignal): Promise<{ pageNumber: number, text: string, image?: string }> }} materials
 * @param {{ pageNumber: number, totalPages: number, kind: 'explain'|'question' }} snapshot
 * @param {AbortSignal} signal
 * @param {{ before: number, after: number }} range
 */
export async function prepareMaterials(materials, snapshot, signal, range) {
  const { pageNumber, totalPages, kind } = snapshot
  const current = materials.material(pageNumber, signal)
  const pages = []
  for (let page = Math.max(1, pageNumber - range.before); page <= Math.min(totalPages, pageNumber + range.after); page += 1) {
    if (page !== pageNumber) pages.push(page)
  }
  const nearbyPages = new Array(pages.length)
  let nextPage = 0
  const extract = async () => {
    while (nextPage < pages.length) {
      signal.throwIfAborted()
      const index = nextPage++
      const page = pages[index]
      const text = await materials.text(page, signal)
      nearbyPages[index] = {
        pageNumber: page,
        text: text.length > PAGE_TEXT_LIMIT ? `${text.slice(0, PAGE_TEXT_LIMIT - 20)}\n【页文字节选】` : text,
      }
    }
  }
  // 与当前页截图并行做有界提取，避免一次把几十页全塞进 PDF.js 队列。
  const workers = Array.from({ length: Math.min(4, pages.length) }, () => extract())
  const [currentPage] = await Promise.all([current, ...workers])
  if (!currentPage.image) throw new Error('当前页图片准备失败。')
  if (kind === 'explain') {
    let images = 0
    for (let index = 0; index < nearbyPages.length && images < NEARBY_IMAGE_LIMIT; index += 1) {
      const page = nearbyPages[index]
      if (page.text.trim()) continue
      const material = await materials.material(page.pageNumber, signal)
      if (!material.image) continue
      nearbyPages[index] = { pageNumber: page.pageNumber, text: page.text, image: material.image }
      images += 1
    }
  }
  signal.throwIfAborted()
  // Kept only for this live turn; nearby images are rendered only when read_pages requests them.
  const getPageImage = async (page, imageSignal) => {
    signal.throwIfAborted()
    imageSignal.throwIfAborted()
    if (!Number.isSafeInteger(page) || !pages.includes(page)) return null
    const material = await materials.material(page, imageSignal)
    signal.throwIfAborted()
    imageSignal.throwIfAborted()
    return material.image || null
  }
  return { currentPage, nearbyPages, getPageImage }
}
