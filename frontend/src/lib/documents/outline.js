// Build from the already-rendered document. Page numbers are always the preview's 1-based
// positions, not the chapter number or the currently configured explanation depth.
import { t } from '@/i18n/Index.js'

const label = element => element.textContent.replace(/\s+/g, ' ').trim()

function pageEntry(page, title) {
  return { page, title: title || t('explanation.pageLabel', { page }), items: [], numbered: !title }
}

function headingTree(entries) {
  const roots = [], parents = []
  for (const item of entries) {
    while (parents.length && parents.at(-1).level >= item.level) parents.pop()
    const siblings = parents.at(-1)?.items ?? roots
    siblings.push(item)
    // Markdown's preamble is a sibling, never a parent of the first heading.
    if (item.level) parents.push(item)
  }
  return roots
}

// @vue-office/docx renders pStyle as a normalised docx_* class, not an HTML heading.
function wordLevel(element) {
  if (element.tagName !== 'P') return Number(element.tagName[1])
  for (const name of element.classList) {
    const match = /^docx_(?:(?:heading|标题)[_-]?)?([1-9])$/i.exec(name)
    if (match) return Number(match[1])
    if (/^docx_(?:title|标题)$/i.test(name)) return 1
  }
  return 0
}

function wordHeadings(pages) {
  const headings = []
  pages.forEach((root, index) => {
    for (const target of root.querySelectorAll('article p[class], h1, h2, h3, h4, h5, h6')) {
      const level = wordLevel(target)
      if (!level) continue
      const title = label(target)
      if (title) headings.push({ level, title, page: index + 1, target, items: [] })
    }
  })
  if (headings[0]?.page > 1) headings.unshift(pageEntry(1, t('explanation.preamble')))
  return headingTree(headings)
}

export function documentOutline({ kind, pdf, office }) {
  if (pdf) return Array.from({ length: pdf.numPages }, (_, i) => pageEntry(i + 1))
  if (kind === 'md') {
    return headingTree(office.units.map(({ title, level }, index) => ({
      level, page: index + 1, title: title || t(level ? 'pdf.untitled' : 'explanation.preamble'), items: [],
    })))
  }
  const pages = office.pages
  if (kind === 'docx') {
    const headings = wordHeadings(pages)
    if (headings.length) return headings
  }
  return pages.map((root, index) => {
    let title = office.slideTitles?.[index]
    if (!title) {
      // Skip repeated master slides, headers and footers. Image-only pages still have a destination.
      const paragraphs = root.querySelectorAll(kind === 'pptx' ? '.slide-wrapper p' : 'article p')
      for (const paragraph of paragraphs) {
        title = label(paragraph)
        if (title) break
      }
    }
    return pageEntry(index + 1, title)
  })
}
