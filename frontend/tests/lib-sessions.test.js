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

async function setup(overrides = {}, settings = {}) {
  const db = new MemoryLearningStore()
  db.settings = { ...db.settings, ...settings }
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

it('creates a session from an upload with the document type and the picked file (no file path in a plain browser)', async () => {
  const { sessions, db, dependencies, a } = await setup()
  const create = vi.spyOn(db, 'create')
  const file = new File(['new pdf'], 'new.pdf', { type: 'application/pdf' })
  const id = await sessions.upload(file)
  expect(id).toEqual(expect.any(String))
  const { session, workspace } = await db.readSession(id)
  expect(session.title).toBe('new.pdf')
  expect(workspace).toMatchObject({
    fileName: 'new.pdf', fileType: 'pdf', totalPages: 3, currentPage: 1, filePath: null,
  })
  expect(workspace).not.toHaveProperty('canvasView')
  expect((await db.readDocument(id)).size).toBe('new pdf'.length)
  // 浏览器没有文件路径：直接上传用户选中的文件，不先 copy 一份。
  expect(create.mock.calls[0][2]).toEqual({ blob: file })
  const [uploaded, uploadedKind] = vi.mocked(dependencies.load).mock.calls[0]
  expect(uploaded).toBe(file)
  expect(uploadedKind).toBe('pdf')
  expect(sessions.getSnapshot()).toMatchObject({ activeSessionId: id, document: { kind: 'pdf' } })
  expect(sessions.getSnapshot().sessions.map(item => item.id)).toEqual(expect.arrayContaining([a.id, id]))
  expect(await db.listSessions()).toHaveLength(3)
})

it('takes an explicit document path and records it without reading the file into a copy', async () => {
  const { sessions, db, dependencies } = await setup()
  const create = vi.spyOn(db, 'create')
  const arrayBuffer = vi.spyOn(Blob.prototype, 'arrayBuffer')
  const file = new File(['picked'], 'picked.pdf', { type: 'application/pdf' })
  const id = await sessions.upload(file, { path: '/home/user/picked.pdf' })
  expect(dependencies.load).toHaveBeenCalledWith(file, 'pdf')
  expect(create.mock.calls[0][2]).toEqual({ path: '/home/user/picked.pdf' })
  expect(arrayBuffer).not.toHaveBeenCalled()
  expect((await db.readSession(id)).workspace.filePath).toBe('/home/user/picked.pdf')
  arrayBuffer.mockRestore()
})

it('caps the session title at 80 code points but keeps the full file name', async () => {
  const { sessions, db } = await setup()
  const longName = `${'🎓'.repeat(90)}.pdf`
  const id = await sessions.upload(new File(['x'], longName, { type: 'application/pdf' }))
  const { session, workspace } = await db.readSession(id)
  expect([...session.title]).toHaveLength(80)
  expect(workspace.fileName).toBe(longName)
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

it('waits for a running answer to finish and save before switching documents', async () => {
  const gate = deferred()
  let emit, signal
  const { sessions, db, a, b } = await setup({
    stream: vi.fn(async (_request, abort, text) => {
      signal = abort
      emit = text
      text('部分回答')
      await gate.promise
      emit('完整回答')
    }),
  })
  await sessions.open(a.id)
  const controller = sessions.getSnapshot().controller
  const sending = controller.send('旧问题')
  await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('submitted'))
  const switching = sessions.open(b.id)
  await vi.waitFor(() => expect(controller.getSnapshot().settling).toBe(true))
  expect(sessions.getSnapshot()).toMatchObject({ busy: true, settling: true })
  expect(signal.aborted).toBe(false)
  gate.resolve()
  expect(await switching).toBe(true)
  await sending
  expect(controller.getSnapshot().settling).toBe(false)
  expect(sessions.getSnapshot().settling).toBe(false)
  expect((await db.readSession(a.id)).messages[1]).toMatchObject({ status: 'completed', content: '完整回答' })
  expect(sessions.getSnapshot().controller.getSnapshot()).toMatchObject({
    workspace: { documentId: 'b' }, messages: [],
  })
})

it('queues rapid switches behind the answer that has to finish first', async () => {
  const gate = deferred()
  const { sessions, db, a, b } = await setup({
    stream: vi.fn(async (_request, _signal, text) => {
      text('回答')
      await gate.promise
    }),
  })
  await sessions.open(a.id)
  const controller = sessions.getSnapshot().controller
  const sending = controller.send('问题')
  await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('submitted'))
  const toB = sessions.open(b.id)
  const toUpload = sessions.open(null)
  await vi.waitFor(() => expect(controller.getSnapshot().settling).toBe(true))
  expect(sessions.getSnapshot().settling).toBe(true)
  gate.resolve()
  expect(await toB).toBe(true)
  expect(await toUpload).toBe(true)
  await sending
  expect(sessions.getSnapshot()).toMatchObject({ activeSessionId: null, controller: null, document: null, busy: false, settling: false })
  expect((await db.readSession(a.id)).messages[1]).toMatchObject({ status: 'completed', content: '回答' })
})

it('keeps and unlocks the open session when its final save fails before a switch', async () => {
  const gate = deferred()
  const { sessions, db, a, b } = await setup({
    stream: vi.fn(async (request, _signal, text) => {
      if (request.input === '第一次') {
        text('完整回答')
        await gate.promise
      } else {
        text('成功回答')
      }
    }),
  })
  await sessions.open(a.id)
  const controller = sessions.getSnapshot().controller
  const store = controller.store
  const saveMessages = store.messages
  const sending = controller.send('第一次')
  await vi.waitFor(() => expect(controller.getSnapshot().messages[1]?.content).toBe('完整回答'))
  store.messages = vi.fn(async () => { throw new Error('quota') })
  const switching = sessions.open(b.id)
  await vi.waitFor(() => expect(controller.getSnapshot().settling).toBe(true))
  expect(sessions.getSnapshot().settling).toBe(true)
  gate.resolve()
  expect(await switching).toBe(false)
  await sending
  expect(sessions.getSnapshot()).toMatchObject({ activeSessionId: a.id, busy: false, settling: false })
  expect(sessions.getSnapshot().error).toContain('保留当前会话')
  // 切换被拒绝后控制器已解锁：用户可以继续当前课件。
  store.messages = saveMessages
  await controller.send('第二次')
  expect(controller.getSnapshot().messages.at(-1)).toMatchObject({ status: 'completed', content: '成功回答' })
})

it('replaces the current courseware only after the running answer finishes', async () => {
  const gate = deferred()
  const { sessions, db, a, dependencies } = await setup({
    stream: vi.fn(async (_request, _signal, text) => {
      text('回答')
      await gate.promise
    }),
  })
  await sessions.open(a.id)
  const controller = sessions.getSnapshot().controller
  const sending = controller.send('问题')
  await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('submitted'))
  const loads = vi.mocked(dependencies.load).mock.calls.length
  const uploading = sessions.upload(new File(['replacement'], 'new.pdf', { type: 'application/pdf' }))
  await vi.waitFor(() => expect(controller.getSnapshot().settling).toBe(true))
  expect(sessions.getSnapshot().settling).toBe(true)
  gate.resolve()
  const id = await uploading
  await sending
  expect(sessions.getSnapshot().settling).toBe(false)
  expect(id).toEqual(expect.any(String))
  expect(vi.mocked(dependencies.load).mock.calls.length).toBe(loads + 1)
  expect((await db.readSession(a.id)).messages[1]).toMatchObject({ status: 'completed', content: '回答' })
  expect(sessions.getSnapshot().activeSessionId).toBe(id)
})

it('cancelling a document password leaves the current session, storage and missing file link untouched', async () => {
  const { sessions, db, dependencies, a, b } = await setup()
  await sessions.open(a.id)
  const file = new File(['locked'], 'locked.pdf', { type: 'application/pdf' })
  dependencies.load.mockResolvedValueOnce(null)
  expect(await sessions.upload(file)).toBeNull()
  dependencies.load.mockResolvedValueOnce(null)
  expect(await sessions.open(b.id)).toBeNull()
  expect(sessions.getSnapshot()).toMatchObject({ activeSessionId: a.id, busy: false, error: '' })
  expect(sessions.getSnapshot().sessions).toHaveLength(2)
  db.loseFile(b.id)
  await sessions.open(b.id)
  dependencies.load.mockResolvedValueOnce(null)
  expect(await sessions.relink(file)).toBe(false)
  expect((await db.readSession(b.id)).workspace.fileMissing).toBe(true)
  expect(sessions.getSnapshot().document.missing).toBe(true)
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

it('persists sidebar pinning (false = completely hidden)', async () => {
  const { sessions, db } = await setup()
  await sessions.setPinned(false)
  expect(sessions.getSnapshot().sidebarPinned).toBe(false)
  expect(db.settings.sidebarPinned).toBe(false)
  await sessions.setPinned(true)
  expect(sessions.getSnapshot().sidebarPinned).toBe(true)
  expect(db.settings.sidebarPinned).toBe(true)
})

it('defaults the sidebar to the left and restores a saved top position', async () => {
  const { sessions } = await setup()
  expect(sessions.getSnapshot().sidebarPosition).toBe('left')

  const top = await setup({}, { sidebarPosition: 'top' })
  expect(top.sessions.getSnapshot().sidebarPosition).toBe('top')

  const db = new MemoryLearningStore()
  db.settings = { ...db.settings, sidebarPosition: 'top' }
  const next = new SessionCoordinator(db, { load: vi.fn(), stream: vi.fn() })
  coordinators.push(next)
  await next.restore()
  expect(next.getSnapshot().sidebarPosition).toBe('top')
})

it('persists the sidebar position and keeps the visible choice when the write fails', async () => {
  const { sessions, db } = await setup()
  await sessions.setSidebarPosition('top')
  expect(sessions.getSnapshot().sidebarPosition).toBe('top')
  expect(db.settings.sidebarPosition).toBe('top')

  const write = vi.spyOn(db, 'sidebarPosition').mockRejectedValueOnce(new Error('quota'))
  await sessions.setSidebarPosition('left')
  expect(sessions.getSnapshot()).toMatchObject({
    sidebarPosition: 'left',
    error: '布局保存失败；当前显示保留，刷新将恢复最后保存的布局。',
  })
  write.mockRestore()
  await sessions.restore()
  expect(sessions.getSnapshot().sidebarPosition).toBe('top')
})

it('saves the dragged tab order and restores the previous order when the server refuses it', async () => {
  const { sessions, db } = await setup()
  const before = sessions.getSnapshot().sessions.map(session => session.id)
  const reversed = [...before].reverse()
  const write = vi.spyOn(db, 'reorder')
  expect(await sessions.reorder(reversed)).toBe(true)
  expect(write).toHaveBeenCalledWith(reversed)
  expect(sessions.getSnapshot().sessions.map(session => session.id)).toEqual(reversed)
  // 顺序是持久化的：重新打开仍是拖动后的顺序。
  expect(await db.listSessions()).toHaveLength(2)
  expect((await db.listSessions()).map(session => session.id)).toEqual(reversed)

  write.mockRejectedValueOnce(new Error('会话列表已变化，请重新排序。'))
  expect(await sessions.reorder(before)).toBe(false)
  expect(sessions.getSnapshot().sessions.map(session => session.id)).toEqual(reversed)
  expect(sessions.getSnapshot().error).toBe('会话列表已变化，请重新排序。')
})

it('appends sessions missing from a dragged order instead of dropping them', async () => {
  const { sessions, db, a, b } = await setup()
  const create = sessions.getSnapshot().sessions.map(session => session.id)
  const [first] = create
  const write = vi.spyOn(db, 'reorder')
  expect(await sessions.reorder([first, 'unknown'])).toBe(true)
  expect(write).toHaveBeenCalledWith([first, ...create.filter(id => id !== first)])
  expect(sessions.getSnapshot().sessions.map(session => session.id)).toEqual([first, ...create.filter(id => id !== first)])
  expect(sessions.getSnapshot().sessions.map(session => session.id).sort()).toEqual([a.id, b.id].sort())
})

it('serializes a failed reorder with closing a tab instead of restoring a deleted tab', async () => {
  const { sessions, db, a, b } = await setup()
  const gate = deferred()
  vi.spyOn(db, 'reorder').mockImplementationOnce(async () => {
    await gate.promise
    throw new Error('会话列表已变化，请重新排序。')
  })
  const remove = vi.spyOn(db, 'remove')
  const ordering = sessions.reorder([b.id, a.id])
  await vi.waitFor(() => expect(db.reorder).toHaveBeenCalledTimes(1))
  const closing = sessions.remove(b.id)
  expect(remove).not.toHaveBeenCalled()
  gate.resolve()
  expect(await ordering).toBe(false)
  await closing
  expect(sessions.getSnapshot().sessions.map(session => session.id)).toEqual([a.id])
})

it('waits for document translation tasks and resumes them if saving prevents a switch', async () => {
  const { sessions, a, b } = await setup()
  await sessions.open(a.id)
  const gate = deferred()
  const tasks = { settle: vi.fn(() => gate.promise), resume: vi.fn() }
  sessions.registerDocumentTasks(a.id, tasks)
  const switching = sessions.open(b.id)
  await vi.waitFor(() => expect(tasks.settle).toHaveBeenCalledTimes(1))
  expect(sessions.getSnapshot().activeSessionId).toBe(a.id)
  gate.resolve()
  expect(await switching).toBe(true)
  expect(tasks.resume).not.toHaveBeenCalled()
  await sessions.open(a.id)
  const controller = sessions.getSnapshot().controller
  vi.spyOn(controller, 'checkpoint').mockRejectedValueOnce(new Error('保存失败，保留当前会话'))
  expect(await sessions.open(b.id)).toBe(false)
  expect(sessions.getSnapshot().activeSessionId).toBe(a.id)
  expect(tasks.resume).toHaveBeenCalledTimes(1)
})

it('prepareUpdate waits for generations and translation, then holds openings until resume', async () => {
  const gate = deferred()
  const { sessions, a, b, db } = await setup({
    stream: vi.fn(async (_request, _signal, emit) => {
      await gate.promise
      emit('回答')
    }),
  })
  await sessions.open(a.id)
  const tasks = { settle: vi.fn(async () => {}), resume: vi.fn() }
  sessions.registerDocumentTasks(a.id, tasks)
  const controller = sessions.getSnapshot().controller
  const answering = controller.send('问题')
  expect(controller.getSnapshot().phase).not.toBe('idle')

  const remembered = vi.spyOn(db, 'lastSession')
  const preparing = sessions.prepareUpdate()
  expect(sessions.prepareUpdate()).toBe(preparing)
  await vi.waitFor(() => expect(tasks.settle).toHaveBeenCalledTimes(1))
  // New requests stay queued until installation fails; they must not be dropped by the OS-open inbox.
  const switched = vi.fn()
  const opening = sessions.open(b.id).then(result => { switched(); return result })

  gate.resolve()
  await answering
  expect(await preparing).toBe(true)
  // 生成落库、翻译暂停、布局不重写、会话不变
  expect(tasks.resume).not.toHaveBeenCalled()
  expect(remembered).not.toHaveBeenCalled()
  expect(sessions.getSnapshot().activeSessionId).toBe(a.id)
  expect(controller.locked).toBe(true)
  expect(switched).not.toHaveBeenCalled()
  expect(db.settings.lastSessionId).toBe(a.id)
  expect(sessions.getSnapshot().activeSessionId).toBe(a.id)

  // 安装失败/取消后解锁，翻译与切换恢复。
  sessions.resumeAfterUpdate()
  expect(tasks.resume).toHaveBeenCalledTimes(1)
  expect(controller.locked).toBe(false)
  expect(await opening).toBe(true)
  expect(sessions.getSnapshot().activeSessionId).toBe(b.id)
})

it('a save failure aborts prepareUpdate, releases the lock and keeps the current session', async () => {
  const { sessions, a, b } = await setup()
  await sessions.open(a.id)
  const tasks = { settle: vi.fn(async () => {}), resume: vi.fn() }
  sessions.registerDocumentTasks(a.id, tasks)
  const controller = sessions.getSnapshot().controller
  vi.spyOn(controller, 'checkpoint').mockRejectedValueOnce(new Error('保存失败，保留当前会话'))

  await expect(sessions.prepareUpdate()).rejects.toThrow('保存失败，保留当前会话')
  expect(tasks.resume).toHaveBeenCalledTimes(1)
  expect(controller.locked).toBe(false)
  expect(sessions.getSnapshot().activeSessionId).toBe(a.id)
  expect(await sessions.open(b.id)).toBe(true)
})

it('prepareUpdate refuses to install when a layout write fails, then releases normal switching', async () => {
  const { sessions, db, a, b } = await setup()
  await sessions.open(a.id)
  vi.spyOn(db, 'panel').mockRejectedValueOnce(new Error('offline'))
  sessions.setExplanationPanel({ width: 420 })

  await expect(sessions.prepareUpdate()).rejects.toThrow('布局保存失败；当前显示保留，刷新将恢复最后保存的布局。')
  expect(await sessions.open(b.id)).toBe(true)
})

it('prepares the session opened by an earlier queued transition, preserving its route and document', async () => {
  const { sessions, db, a, b } = await setup()
  await sessions.open(a.id)
  const gate = deferred()
  const read = db.readSession.bind(db)
  vi.spyOn(db, 'readSession').mockImplementationOnce(async id => {
    await gate.promise
    return read(id)
  })
  const opening = sessions.open(b.id)
  const preparing = sessions.prepareUpdate()
  await vi.waitFor(() => expect(db.readSession).toHaveBeenCalledWith(b.id))
  expect(sessions.getSnapshot().activeSessionId).toBe(a.id)
  gate.resolve()
  expect(await opening).toBe(true)
  await preparing
  expect(sessions.getSnapshot().activeSessionId).toBe(b.id)
  expect(db.settings.lastSessionId).toBe(b.id)
  const controller = sessions.getSnapshot().controller
  const position = controller.getSnapshot().workspace.currentPage
  controller.focusPage(3)
  expect(controller.getSnapshot().workspace.currentPage).toBe(position)
  sessions.resumeAfterUpdate()
  controller.focusPage(3)
  expect(controller.getSnapshot().workspace.currentPage).toBe(3)
})

it('does not release a failed preparation until the running translation also settles', async () => {
  const { sessions, a } = await setup()
  await sessions.open(a.id)
  const gate = deferred()
  const tasks = { settle: vi.fn(() => gate.promise), resume: vi.fn() }
  sessions.registerDocumentTasks(a.id, tasks)
  vi.spyOn(sessions.getSnapshot().controller, 'checkpoint').mockRejectedValueOnce(new Error('保存失败'))
  const preparation = sessions.prepareUpdate()
  const failed = expect(preparation).rejects.toThrow('保存失败')
  await vi.waitFor(() => expect(tasks.settle).toHaveBeenCalled())
  expect(tasks.resume).not.toHaveBeenCalled()
  gate.resolve()
  await failed
  expect(tasks.resume).toHaveBeenCalledTimes(1)
  expect(sessions.getSnapshot().busy).toBe(false)
})

it('retries the unsaved layout on an explicit prepare retry before allowing installation', async () => {
  const { sessions, db, a } = await setup()
  await sessions.open(a.id)
  vi.spyOn(db, 'panel').mockRejectedValueOnce(new Error('offline'))
  sessions.setExplanationPanel({ width: 420 })
  await expect(sessions.prepareUpdate()).rejects.toThrow('布局保存失败')
  expect(db.settings.explanationPanel?.width).not.toBe(420)
  await sessions.prepareUpdate()
  expect(db.settings.explanationPanel).toMatchObject({ width: 420 })
  expect(db.settings.lastSessionId).toBe(a.id)
  sessions.resumeAfterUpdate()
})
