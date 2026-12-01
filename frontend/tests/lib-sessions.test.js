import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newSession } from '@/lib/storage/learning-store.js'
import { MemoryLearningStore } from './memory-learning-store.js'
import { SessionCoordinator } from '@/lib/learning/sessions.js'
import { locale } from '@/i18n/Index.js'

// jsdom's Blob/File lack arrayBuffer; the browser has it natively.
if (typeof Blob.prototype.arrayBuffer !== 'function') {
  Blob.prototype.arrayBuffer = function arrayBuffer() {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error)
      reader.readAsArrayBuffer(this)
    })
  }
}

beforeEach(() => { locale.value = 'zh-CN' })

const coordinators = []
function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}
const pdf = (content = 'PDF') => new Blob([content], { type: 'application/pdf' })

function materials(kind, label) {
  return {
    prepare: vi.fn(async snapshot => ({
      currentPage: { pageNumber: snapshot.pageNumber, text: label, image: 'image' },
      nearbyPages: [],
    })),
    destroy: vi.fn(async () => {}),
    view: { kind, pdf: { numPages: 3 } },
  }
}

function loader() {
  const created = []
  const load = vi.fn(async (blob, kind) => {
    const handle = materials(kind, `blob-${blob.size}`)
    created.push(handle)
    return { totalPages: 3, materials: handle }
  })
  return { load, created }
}

async function setup(overrides = {}) {
  const db = new MemoryLearningStore()
  const a = newSession('A'), b = newSession('B')
  await db.create(a, { documentId: 'a', fileName: 'a.pdf', fileType: 'pdf', fileSize: 1, totalPages: 3, currentPage: 1 }, { blob: pdf('A') })
  await db.create(b, { documentId: 'b', fileName: 'b.pdf', fileType: 'pdf', fileSize: 1, totalPages: 3, currentPage: 2 }, { blob: pdf('B') })
  const { load, created } = loader()
  const dependencies = {
    load,
    stream: vi.fn(async (_request, _signal, emit) => { emit('回答') }),
    ...overrides,
  }
  const sessions = new SessionCoordinator(db, dependencies)
  coordinators.push(sessions)
  await sessions.restore()
  return { db, a, b, sessions, dependencies, created }
}

afterEach(async () => {
  for (const coordinator of coordinators.splice(0)) coordinator.close()
  await new Promise(resolve => setTimeout(resolve, 0))
})

it('restores sessions and preferences without opening a document', async () => {
  const { sessions, dependencies } = await setup()
  const snapshot = sessions.getSnapshot()
  expect(snapshot).toMatchObject({
    activeSessionId: null,
    controller: null,
    document: null,
    busy: false,
    ready: true,
    error: '',
    sidebarPinned: true,
    explanationPanel: { collapsed: false, width: 380 },
    chatPanel: { collapsed: false, width: 400 },
  })
  expect(snapshot.sessions.map(session => session.title).sort()).toEqual(['A', 'B'])
  expect(dependencies.load).not.toHaveBeenCalled()
})

it('opens a session with its document and closes it when the route returns to the upload page', async () => {
  const { sessions, a } = await setup()
  expect(await sessions.open(a.id)).toBe(true)
  const open = sessions.getSnapshot()
  expect(open).toMatchObject({ activeSessionId: a.id, busy: false, error: '' })
  expect(open.controller.getSnapshot()).toMatchObject({ workspace: { documentId: 'a', currentPage: 1 }, messages: [] })
  expect(open.controller.getSnapshot().ready).toBe(true)
  expect(open.document).toMatchObject({ kind: 'pdf', pdf: { numPages: 3 } })

  expect(await sessions.open(null)).toBe(true)
  expect(sessions.getSnapshot()).toMatchObject({ activeSessionId: null, controller: null, document: null })
})

it('reports a missing session in Chinese, keeps the open one, and reopens the same session for free', async () => {
  const { sessions, dependencies, a } = await setup()
  await sessions.open(a.id)
  expect(await sessions.open('missing')).toBe(false)
  expect(sessions.getSnapshot()).toMatchObject({
    activeSessionId: a.id, busy: false, error: '会话不存在或已被删除。',
  })
  expect(await sessions.open(a.id)).toBe(true)
  expect(dependencies.load).toHaveBeenCalledTimes(1)
})

it('stores every route it settles on for 「启动时恢复上次的会话」, but not a failed one or the same one twice', async () => {
  const { db, sessions, a, b } = await setup()
  const remembered = vi.spyOn(db, 'lastSession')
  await sessions.open(a.id)
  await sessions.open(a.id)
  await sessions.open('missing')
  await sessions.open(b.id)
  await sessions.open(null)
  await sessions.layoutWrites
  expect(remembered.mock.calls).toEqual([[a.id], [b.id], [null]])
  expect(db.settings.lastSessionId).toBeNull()

  // A new start-up reads it back.
  await db.lastSession(b.id)
  const next = new SessionCoordinator(db, { load: loader().load, stream: vi.fn() })
  coordinators.push(next)
  await next.restore()
  expect(next.getSnapshot().lastSessionId).toBe(b.id)
})

it('creates a session from an upload with the document type and blob (no file path in a plain browser)', async () => {
  const { sessions, db, dependencies, a } = await setup()
  const id = await sessions.upload(new File(['new pdf'], 'new.pdf', { type: 'application/pdf' }))
  expect(id).toEqual(expect.any(String))
  const { session, workspace } = await db.readSession(id)
  expect(session.title).toBe('new.pdf')
  expect(workspace).toMatchObject({
    fileName: 'new.pdf', fileType: 'pdf', totalPages: 3, currentPage: 1, filePath: null,
  })
  expect(workspace).not.toHaveProperty('canvasView')
  expect((await db.readDocument(id)).size).toBe('new pdf'.length)
  const [uploaded, uploadedKind] = vi.mocked(dependencies.load).mock.calls[0]
  expect(uploaded.type).toBe('application/pdf')
  expect(uploaded.size).toBe('new pdf'.length)
  expect(uploadedKind).toBe('pdf')
  expect(sessions.getSnapshot()).toMatchObject({ activeSessionId: id, document: { kind: 'pdf' } })
  expect(sessions.getSnapshot().sessions.map(item => item.id)).toEqual(expect.arrayContaining([a.id, id]))
  expect(await db.listSessions()).toHaveLength(3)
})

describe('desktop documents on disk', () => {
  afterEach(() => { delete window.deckrush })

  it('records only the path of a document opened in the desktop app', async () => {
    window.deckrush = { filePath: file => `/home/user/课件/${file.name}` }
    const { sessions, db } = await setup()
    const create = vi.spyOn(db, 'create')
    const id = await sessions.upload(new File(['new pdf'], 'new.pdf', { type: 'application/pdf' }))
    expect(create.mock.calls[0][2]).toEqual({ path: '/home/user/课件/new.pdf' })
    expect((await db.readSession(id)).workspace.filePath).toBe('/home/user/课件/new.pdf')
  })

  it('opens a session whose file is gone with its history, reports it, and takes another file of the same type', async () => {
    window.deckrush = { filePath: file => `/home/user/新位置/${file.name}` }
    const { sessions, db, a, dependencies } = await setup()
    db.loseFile(a.id)
    expect(await sessions.open(a.id)).toBe(true)
    const missing = sessions.getSnapshot()
    expect(missing.document).toMatchObject({ kind: 'pdf', missing: true, fileName: 'a.pdf' })
    expect(missing.controller.getSnapshot().workspace).toMatchObject({ documentId: 'a' })
    // Generating needs the document.
    await missing.controller.explainPage(1)
    expect(missing.controller.getSnapshot().error).toBe('找不到课件文件，它可能已被移动、改名或删除。')
    const loads = vi.mocked(dependencies.load).mock.calls.length

    expect(await sessions.relink(new File(['x'], 'other.pptx'))).toBe(false)
    expect(sessions.getSnapshot().error).toBe('请选择与原课件相同类型的文件。')
    const installs = sessions.getSnapshot().installs
    expect(await sessions.relink(new File(['moved'], 'a.pdf', { type: 'application/pdf' }))).toBe(true)
    const relinked = sessions.getSnapshot()
    expect(relinked.document).toMatchObject({ kind: 'pdf' })
    expect(relinked.document.missing).toBeUndefined()
    expect(relinked.installs).toBe(installs + 1)
    expect(dependencies.load).toHaveBeenCalledTimes(loads + 1)
    expect((await db.readSession(a.id)).workspace).toMatchObject({ filePath: '/home/user/新位置/a.pdf', fileMissing: false })
    // The failed explanation from before is still part of the session.
    expect(relinked.controller.getSnapshot().messages.some(message => message.kind === 'explain')).toBe(true)
  })

  it('stores a changed page count when an edited document opens', async () => {
    const { sessions, db, b, dependencies } = await setup()
    vi.mocked(dependencies.load).mockResolvedValueOnce({ totalPages: 1, materials: materials('pdf', 'edited') })
    await sessions.open(b.id)
    expect(sessions.getSnapshot().controller.getSnapshot().workspace).toMatchObject({ totalPages: 1, currentPage: 1 })
    expect((await db.readSession(b.id)).workspace).toMatchObject({ totalPages: 1, currentPage: 1 })
  })
})

it('uploads presentations and keeps their type', async () => {
  const { sessions, db, dependencies } = await setup()
  const file = new File(['slides'], 'slides.pptx', {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  })
  const id = await sessions.upload(file)
  expect((await db.readSession(id)).workspace).toMatchObject({ fileType: 'pptx', fileName: 'slides.pptx' })
  expect(dependencies.load).toHaveBeenCalledWith(expect.any(Blob), 'pptx')
  expect(sessions.getSnapshot().document).toMatchObject({ kind: 'pptx' })
})

it('rejects unsupported and legacy office uploads without touching the open session', async () => {
  const { sessions, db, dependencies, a } = await setup()
  await sessions.open(a.id)
  const loads = vi.mocked(dependencies.load).mock.calls.length
  expect(await sessions.upload(new File(['x'], 'notes.txt', { type: 'text/plain' }))).toBeNull()
  expect(sessions.getSnapshot()).toMatchObject({
    activeSessionId: a.id, error: '仅支持 PDF、PPT（.pptx）、Word（.docx）和 Markdown（.md）文件。',
  })
  expect(await sessions.upload(new File(['x'], 'old.ppt'))).toBeNull()
  expect(sessions.getSnapshot().error).toBe('暂不支持旧版 .ppt / .doc 文件，请另存为 .pptx / .docx 后再上传。')
  expect(dependencies.load).toHaveBeenCalledTimes(loads)
  expect(await db.listSessions()).toHaveLength(2)
  expect(sessions.getSnapshot().busy).toBe(false)
})

it('queues a route change behind an upload that is still saving', async () => {
  const { sessions, dependencies, a } = await setup()
  const gate = deferred()
  const load = dependencies.load
  vi.mocked(dependencies.load).mockImplementationOnce(async (blob, kind) => {
    await gate.promise
    return load(blob, kind)
  })
  const uploading = sessions.upload(new File(['new'], 'new.pdf', { type: 'application/pdf' }))
  await vi.waitFor(() => expect(dependencies.load).toHaveBeenCalledTimes(1))
  const opening = sessions.open(a.id)
  await vi.waitFor(() => expect(sessions.getSnapshot().busy).toBe(true))
  gate.resolve()
  expect(await uploading).toEqual(expect.any(String))
  expect(await opening).toBe(true)
  expect(sessions.getSnapshot()).toMatchObject({ activeSessionId: a.id, busy: false })
  expect(sessions.getSnapshot().controller.getSnapshot().workspace).toMatchObject({ documentId: 'a' })
  expect(sessions.getSnapshot().sessions).toHaveLength(3)
})

it('removes the open session and closes its controller while keeping the others', async () => {
  const { sessions, db, a, b, created } = await setup()
  await sessions.open(a.id)
  const handle = created.at(-1)
  expect(await sessions.remove(b.id)).toBe(false)
  expect(sessions.getSnapshot().activeSessionId).toBe(a.id)
  expect(sessions.getSnapshot().controller.getSnapshot().workspace?.documentId).toBe('a')
  expect(handle.destroy).not.toHaveBeenCalled()

  expect(await sessions.remove(a.id)).toBe(true)
  expect(sessions.getSnapshot()).toMatchObject({ activeSessionId: null, controller: null, document: null })
  expect(handle.destroy).toHaveBeenCalledTimes(1)
  expect(await db.listSessions()).toHaveLength(0)
})

it('destroys the replaced document and the one open on close', async () => {
  const { sessions, a, b, created } = await setup()
  await sessions.open(a.id)
  const first = created.at(-1)
  await sessions.open(b.id)
  expect(first.destroy).toHaveBeenCalledTimes(1)
  const second = created.at(-1)
  expect(second.destroy).not.toHaveBeenCalled()

  sessions.close()
  expect(second.destroy).toHaveBeenCalledTimes(1)
  expect(await sessions.open(a.id)).toBe(false)
  expect(created).toHaveLength(2)
})

it('checkpoints the open position before switching documents', async () => {
  const { sessions, db, a, b } = await setup()
  await sessions.open(a.id)
  sessions.getSnapshot().controller.focusPage(3)
  expect(await sessions.open(b.id)).toBe(true)
  expect((await db.readSession(a.id)).workspace).toMatchObject({ currentPage: 3 })
})

it('switches documents while an answer streams, keeping only its stopped partial text', async () => {
  const gate = deferred()
  let emit, signal
  const { sessions, db, a, b } = await setup({
    stream: vi.fn(async (_request, abort, text) => {
      signal = abort
      emit = text
      text('部分回答')
      await gate.promise
    }),
  })
  await sessions.open(a.id)
  const sending = sessions.getSnapshot().controller.send('旧问题')
  await vi.waitFor(() => expect(sessions.getSnapshot().controller.getSnapshot().phase).toBe('submitted'))
  expect(await sessions.open(b.id)).toBe(true)
  expect(signal.aborted).toBe(true)
  emit('迟到内容')
  gate.resolve()
  await sending
  expect((await db.readSession(a.id)).messages[1]).toMatchObject({ status: 'stopped', content: '部分回答' })
  expect(sessions.getSnapshot().controller.getSnapshot()).toMatchObject({
    workspace: { documentId: 'b' }, messages: [],
  })
})

it('reports load and storage failures in Chinese and keeps the open session', async () => {
  const { sessions, db, dependencies, a, b, created } = await setup()
  await sessions.open(a.id)
  vi.mocked(dependencies.load).mockRejectedValueOnce(new Error('无法加载目标 PDF'))
  expect(await sessions.open(b.id)).toBe(false)
  expect(sessions.getSnapshot()).toMatchObject({ activeSessionId: a.id, busy: false, error: '无法加载目标 PDF' })

  vi.spyOn(db, 'create').mockRejectedValueOnce(new Error('Network Error'))
  expect(await sessions.upload(new File(['new'], 'new.pdf', { type: 'application/pdf' }))).toBeNull()
  expect(sessions.getSnapshot()).toMatchObject({
    activeSessionId: a.id,
    busy: false,
    error: '保存或读取失败，请检查网络后重试。',
  })
  expect(await db.listSessions()).toHaveLength(2)
  expect(created.at(-1).destroy).toHaveBeenCalledTimes(1)
})

it('does not publish a document load that finishes after closing', async () => {
  const { sessions, dependencies, a, b, created } = await setup()
  await sessions.open(a.id)
  const gate = deferred()
  const load = dependencies.load
  vi.mocked(dependencies.load).mockImplementationOnce(async () => {
    await gate.promise
    return load(pdf('B'), 'pdf')
  })
  const opening = sessions.open(b.id)
  await vi.waitFor(() => expect(dependencies.load).toHaveBeenCalledTimes(2))
  sessions.close()
  gate.resolve()
  expect(await opening).toBe(false)
  expect(sessions.getSnapshot().activeSessionId).toBe(a.id)
  expect(created.at(-1).destroy).toHaveBeenCalledTimes(1)
})

it('persists both side panels and restores the last saved layout after a failed write', async () => {
  const { sessions, db, a } = await setup()
  await sessions.open(a.id)
  await sessions.setChatPanel({ width: 450 })
  expect(sessions.getSnapshot().chatPanel).toEqual({ collapsed: false, width: 450 })
  expect(db.settings.chatPanel).toEqual({ collapsed: false, width: 450 })
  await sessions.setChatPanel({ collapsed: true })
  expect(db.settings.chatPanel).toEqual({ collapsed: true, width: 450 })
  await sessions.setExplanationPanel({ collapsed: true, width: 320 })
  expect(db.settings.explanationPanel).toEqual({ collapsed: true, width: 320 })
  expect(sessions.getSnapshot().chatPanel).toEqual({ collapsed: true, width: 450 })

  const save = vi.spyOn(db, 'panel').mockRejectedValueOnce(new Error('quota'))
  await sessions.setExplanationPanel({ width: 500 })
  expect(sessions.getSnapshot()).toMatchObject({
    explanationPanel: { collapsed: true, width: 500 },
    error: '布局保存失败；当前显示保留，刷新将恢复最后保存的布局。',
  })
  save.mockRestore()
  await sessions.restore()
  expect(sessions.getSnapshot()).toMatchObject({
    explanationPanel: { collapsed: true, width: 320 },
    chatPanel: { collapsed: true, width: 450 },
  })
})

it('persists the translation settings with the layout and restores them', async () => {
  const { sessions, db } = await setup()
  expect(sessions.getSnapshot().translation).toEqual({ showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'browser' })
  await sessions.setTranslation({ showOriginal: false })
  await sessions.setTranslation({ targetLanguage: 'ja' })
  expect(db.settings.translation).toEqual({ showOriginal: false, sourceLanguage: 'auto', targetLanguage: 'ja' })
  db.settings.translation = { showOriginal: true, sourceLanguage: 'en', targetLanguage: 'zh-Hant' }
  await sessions.restore()
  expect(sessions.getSnapshot().translation).toEqual({ showOriginal: true, sourceLanguage: 'en', targetLanguage: 'zh-Hant' })
})

it('ignores layout writes before the store is restored', async () => {
  const db = new MemoryLearningStore()
  const sessions = new SessionCoordinator(db, { load: vi.fn(), stream: vi.fn() })
  coordinators.push(sessions)
  expect(await sessions.setChatPanel({ width: 500 })).toBeUndefined()
  expect(sessions.getSnapshot().chatPanel.width).toBe(400)
  expect(db.settings.chatPanel).toBeNull()
})

it('persists session titles and sidebar pinning', async () => {
  const { sessions, db, a } = await setup()
  await sessions.rename(a.id, '  我的课件  ')
  expect((await db.readSession(a.id)).session).toMatchObject({ title: '我的课件', customTitle: true })
  expect(sessions.getSnapshot().sessions.find(session => session.id === a.id).title).toBe('我的课件')

  await sessions.rename(a.id, ' '.repeat(3))
  expect(sessions.getSnapshot().error).toBe('会话名称需为 1～80 个字符。')
  expect((await db.readSession(a.id)).session.title).toBe('我的课件')

  await sessions.setPinned(false)
  expect(sessions.getSnapshot().sidebarPinned).toBe(false)
  expect(db.settings.sidebarPinned).toBe(false)
})
