import { describe, expect, it } from 'vitest'
import { documentKind, isLegacyOffice } from '@/lib/documents/kinds.js'

const file = (name, type = '') => new File(['x'], name, { type })

describe('documentKind', () => {
  it.each([
    ['lesson.pdf', 'pdf'],
    ['DECK.PPTX', 'pptx'],
    ['notes.docx', 'docx'],
    ['README.md', 'md'],
    ['notes.Markdown', 'md'],
    ['lesson.pdf.bak', null],
    ['no-extension', null],
    ['', null],
  ])('recognises %s by extension', (name, kind) => {
    expect(documentKind(file(name))).toBe(kind)
  })

  it('falls back to the MIME type when the name has no known extension', () => {
    expect(documentKind(file('blob', 'application/pdf'))).toBe('pdf')
    expect(documentKind(file('blob', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'))).toBe('pptx')
    expect(documentKind(file('blob', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'))).toBe('docx')
    expect(documentKind(file('blob', 'APPLICATION/PDF'))).toBe('pdf')
    expect(documentKind(file('blob', 'text/markdown; charset=utf-8'))).toBe('md')
    expect(documentKind(file('blob', 'text/plain'))).toBeNull()
  })

  it('prefers the extension when the browser reports a different type', () => {
    expect(documentKind(file('slides.pptx', 'application/pdf'))).toBe('pptx')
  })

  it('does not accept a missing file', () => {
    expect(documentKind(undefined)).toBeNull()
    expect(documentKind({})).toBeNull()
  })
})

describe('isLegacyOffice', () => {
  it('flags binary .ppt / .doc files that must be re-saved as .pptx / .docx', () => {
    expect(isLegacyOffice(file('old.ppt'))).toBe(true)
    expect(isLegacyOffice(file('report.DOC'))).toBe(true)
    expect(isLegacyOffice(file('slides.pptx'))).toBe(false)
    expect(isLegacyOffice(file('report.docx'))).toBe(false)
    expect(isLegacyOffice(file('lesson.pdf'))).toBe(false)
    expect(isLegacyOffice(null)).toBe(false)
    expect(documentKind(file('old.ppt'))).toBeNull()
  })
})
