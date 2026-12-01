// 课件类型：PDF 由 pdf.js 渲染；PPT / Word 由 @vue-office 渲染。
// @vue-office 只解析 Office Open XML（.pptx / .docx），旧版二进制 .ppt / .doc 无法预览。

export const DOCUMENT_KINDS = ['pdf', 'pptx', 'docx']

const EXTENSIONS = { pdf: 'pdf', pptx: 'pptx', docx: 'docx' }
const MIME_TYPES = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
}
const LEGACY_EXTENSIONS = new Set(['ppt', 'doc'])

export const UPLOAD_ACCEPT = '.pdf,.pptx,.docx,' + Object.keys(MIME_TYPES).join(',')
/** 重新选择课件文件时只接受同一种类型。 */
export const KIND_ACCEPT = Object.fromEntries(Object.entries(EXTENSIONS).map(([extension, kind]) => [
  kind, [`.${extension}`, ...Object.keys(MIME_TYPES).filter(mime => MIME_TYPES[mime] === kind)].join(','),
]))

function extension(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name || ''))
  return match ? match[1].toLowerCase() : ''
}

/** @returns {'pdf'|'pptx'|'docx'|null} */
export function documentKind(file) {
  return EXTENSIONS[extension(file?.name)] ?? MIME_TYPES[String(file?.type || '').toLowerCase()] ?? null
}

/** 旧版 Office 二进制格式：需要提示用户另存为 .pptx / .docx。 */
export function isLegacyOffice(file) {
  return LEGACY_EXTENSIONS.has(extension(file?.name))
}

export const DOCUMENT_MIME = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}
