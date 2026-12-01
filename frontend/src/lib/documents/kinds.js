// 课件类型：PDF 由 pdf.js 渲染；PPT / Word 由 @vue-office 渲染；Markdown 由 markdown-it 渲染（按标题划分，见 markdown.js）。
// @vue-office 只解析 Office Open XML（.pptx / .docx），旧版二进制 .ppt / .doc 无法预览。

export const DOCUMENT_KINDS = ['pdf', 'pptx', 'docx', 'md']

const EXTENSIONS = { pdf: 'pdf', pptx: 'pptx', docx: 'docx', md: 'md', markdown: 'md' }
const MIME_TYPES = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'text/markdown': 'md',
  'text/x-markdown': 'md',
}
const LEGACY_EXTENSIONS = new Set(['ppt', 'doc'])

/** 每种课件在文件选择框里的 accept（重新选择课件文件时只接受同一种类型）。 */
export const KIND_ACCEPT = Object.fromEntries(DOCUMENT_KINDS.map(kind => [kind, [
  ...Object.keys(EXTENSIONS).filter(name => EXTENSIONS[name] === kind).map(name => `.${name}`),
  ...Object.keys(MIME_TYPES).filter(mime => MIME_TYPES[mime] === kind),
].join(',')]))
export const UPLOAD_ACCEPT = Object.values(KIND_ACCEPT).join(',')

function extension(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name || ''))
  return match ? match[1].toLowerCase() : ''
}

/** @returns {'pdf'|'pptx'|'docx'|'md'|null} */
export function documentKind(file) {
  return EXTENSIONS[extension(file?.name)] ?? MIME_TYPES[String(file?.type || '').toLowerCase().split(';')[0]] ?? null
}

/** 旧版 Office 二进制格式：需要提示用户另存为 .pptx / .docx。 */
export function isLegacyOffice(file) {
  return LEGACY_EXTENSIONS.has(extension(file?.name))
}

export const DOCUMENT_MIME = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown',
}
