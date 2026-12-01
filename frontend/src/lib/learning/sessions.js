import { t } from '@/i18n/Index.js'
import { LearningController } from './controller.js'
import { newSession } from '../storage/learning-store.js'
import { CHAT_PANEL, EXPLANATION_PANEL, panelPreferences } from '../layout/panels.js'
import { documentKind, isLegacyOffice, DOCUMENT_MIME } from '../documents/kinds.js'
import { documentSource } from '../documents/source.js'
import { translationSettings } from '../translation/languages.js'

/**
 * @typedef {{ prepare: Function, destroy(): Promise<void>|void, attach?(sessionId: string): void,
 *   view: { kind: 'pdf'|'pptx'|'docx'|'md' } & Record<string, unknown> }} MaterialHandle
 *   `attach`: the session the document belongs to is known (Markdown resolves its relative images through it).
 * @typedef {{ load(blob: Blob, kind: 'pdf'|'pptx'|'docx'|'md'): Promise<{ totalPages: number, materials: MaterialHandle }>, stream: Function }} SessionDependencies
 */

/**
 * Sessions are created only by opening a document; the route decides which one is open.
 * A transition commits storage before publishing a new session. Only one document is live.
 * In the desktop app a session records where its document is on disk; when that file is gone the session still
 * opens (its explanations and chat stay readable), the preview reports the missing file and `relink` takes another.
 */
export class SessionCoordinator {
  constructor(database, dependencies) {
    this.database = database
    this.dependencies = dependencies
    this.snapshot = {
      sessions: [],
      activeSessionId: null,
      sidebarPinned: true,
      explanationPanel: panelPreferences(null, EXPLANATION_PANEL),
      chatPanel: panelPreferences(null, CHAT_PANEL),
      translation: translationSettings(null),
      /** Session open when the app was last left (null = the new-session page), read once at start-up. */
      lastSessionId: null,
      busy: false,
      ready: false,
      error: '',
      controller: null,
      document: null,
      /** Counts installed documents: the learning area remounts when a session gets its document again (relink). */
      installs: 0,
    }
    this.listeners = new Set()
    this.materials = null
    this.version = 0
    this.refreshVersion = 0
    this.closed = false
    this.layoutWrites = Promise.resolve()
    /** The route last stored for 「启动时恢复上次的会话」 (see rememberRoute). */
    this.remembered = null
    this.queue = Promise.resolve()
    this.getSnapshot = () => this.snapshot
    this.subscribe = (listener) => {
      this.listeners.add(listener)
      return () => { this.listeners.delete(listener) }
    }
    this.setExplanationPanel = (patch) => this.setPanel('explanationPanel', EXPLANATION_PANEL, patch)
    this.setChatPanel = (patch) => this.setPanel('chatPanel', CHAT_PANEL, patch)
    this.setTranslation = (patch) => this.saveLayout('translation', translationSettings({ ...this.snapshot.translation, ...patch }))
  }

  /** One side panel's preferences, clamped to its width range. */
  setPanel(key, spec, patch) {
    return this.saveLayout(key, panelPreferences({ ...this.snapshot[key], ...patch }, spec))
  }

  /** Layout preferences (side panels, translation settings) share one write queue; a failed write keeps what is on screen. */
  saveLayout(key, value) {
    if (this.closed || !this.snapshot.ready) return Promise.resolve()
    this.publish({ [key]: value })
    return this.queueLayoutWrite(() => (key === 'translation' ? this.database.translation(value) : this.database.panel(key, value)))
  }

  queueLayoutWrite(write) {
    const writing = this.layoutWrites.then(write)
    this.layoutWrites = writing.catch(() => this.publish({ error: t('workbench.layoutSaveFailed') }))
    return this.layoutWrites
  }

  /** Every route the app settles on is stored, so 「启动时恢复上次的会话」 reopens where the app was closed. */
  rememberRoute(sessionId) {
    if (this.closed || sessionId === this.remembered) return
    this.remembered = sessionId
    void this.queueLayoutWrite(() => this.database.lastSession(sessionId))
  }

  publish(update) {
    if (this.closed) return
    this.snapshot = { ...this.snapshot, ...update }
    for (const listener of this.listeners) listener()
  }

  controller(sessionId, initial, materials) {
    const session = initial.session ?? { id: sessionId, title: initial.workspace?.fileName ?? '' }
    return new LearningController(this.database.scoped(sessionId), {
      prepare: (snapshot, signal, range) => materials.prepare(snapshot, signal, range),
      stream: this.dependencies.stream,
      // 会话可随时改名：每次发送取侧边栏（已刷新）的最新标题，避免服务端标题停留在旧值。
      session: () => this.snapshot.sessions.find(item => item.id === sessionId) ?? session,
    }, { ...initial, session })
  }

  /**
   * Load a session and its document. A document file that is gone yields materials that only report it
   * (view.missing); a document whose page count changed since it was opened (edited) updates the stored count.
   */
  async prepare(sessionId) {
    const data = await this.database.readSession(sessionId)
    if (data.workspace.fileMissing) {
      const materials = missingMaterials(data.workspace)
      return { session: data.session, controller: this.controller(sessionId, data, materials), materials }
    }
    const loaded = await this.dependencies.load(await this.database.readDocument(sessionId), data.workspace.fileType)
    loaded.materials.attach?.(sessionId)
    if (loaded.totalPages !== data.workspace.totalPages) {
      try {
        await this.database.pages(sessionId, loaded.totalPages)
        data.workspace = {
          ...data.workspace, totalPages: loaded.totalPages, currentPage: Math.min(data.workspace.currentPage, loaded.totalPages),
        }
      } catch (cause) {
        await loaded.materials.destroy()
        throw cause
      }
    }
    return { session: data.session, controller: this.controller(sessionId, data, loaded.materials), materials: loaded.materials }
  }

  async install(prepared, version) {
    if (this.closed || version !== this.version) {
      await prepared?.materials?.destroy()
      return
    }
    const previous = this.materials
    this.unsubscribe?.()
    this.materials = prepared?.materials ?? null
    this.publish({
      activeSessionId: prepared?.session.id ?? null,
      controller: prepared?.controller ?? null,
      document: prepared?.materials.view ?? null,
      installs: this.snapshot.installs + 1,
    })
    if (prepared) {
      let previousSnapshot = prepared.controller.getSnapshot()
      this.unsubscribe = prepared.controller.subscribe(() => {
        const next = prepared.controller.getSnapshot()
        const changedConversation = next.phase === 'idle' && (previousSnapshot.phase !== 'idle' || previousSnapshot.messages !== next.messages)
        previousSnapshot = next
        if (changedConversation) void this.refresh().catch(() => this.publish({ error: t('workbench.sessionListFailed') }))
      })
    } else {
      this.unsubscribe = undefined
    }
    await previous?.destroy()
  }

  async refresh() {
    const version = ++this.refreshVersion
    const sessions = await this.database.listSessions()
    if (version === this.refreshVersion) this.publish({ sessions })
  }

  /** Sidebar search: recent sessions for an empty query, otherwise title / file / message matches (server-side). */
  async search(query) {
    return this.database.search(query)
  }

  /**
   * Runs one storage transition after the previous one finished (route changes may arrive while an
   * upload is still being saved). Resolves to the action's result, or undefined when it failed.
   */
  transition(action) {
    const run = this.queue.then(() => this.runTransition(action))
    this.queue = run.catch(() => undefined)
    return run
  }

  async runTransition(action) {
    if (this.closed) return undefined
    const version = ++this.version
    const controller = this.snapshot.controller
    controller?.setLocked(true)
    this.publish({ busy: true, error: '' })
    try {
      return await action(version)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : ''
      this.publish({ error: /[\u3400-\u9fff]/.test(message) ? message : t('workbench.storageFailed') })
      return undefined
    } finally {
      controller?.setLocked(false)
      this.snapshot.controller?.setLocked(false)
      if (version === this.version) this.publish({ busy: false })
    }
  }

  async restore() {
    // Strict Mode may close and re-open the same instance; stale loads stay invalid.
    this.closed = false
    await this.transition(async () => {
      const { settings, sessions } = await this.database.initialize()
      this.publish({
        sessions,
        sidebarPinned: settings.sidebarPinned,
        explanationPanel: panelPreferences(settings.explanationPanel, EXPLANATION_PANEL),
        chatPanel: panelPreferences(settings.chatPanel, CHAT_PANEL),
        translation: translationSettings(settings.translation),
        lastSessionId: settings.lastSessionId ?? null,
      })
      this.remembered = settings.lastSessionId ?? null
    })
    this.publish({ ready: true })
  }

  /**
   * Open the session named by the route (`null` = the upload page).
   * @returns {Promise<boolean>} false when the session could not be opened.
   */
  async open(sessionId) {
    const target = sessionId ?? null
    const opened = !this.snapshot.busy && target === this.snapshot.activeSessionId ? true : await this.transition(async (version) => {
      if (target === this.snapshot.activeSessionId) return true
      await this.snapshot.controller?.checkpoint()
      if (!target) {
        await this.install(null, version)
        return true
      }
      const prepared = await this.prepare(target)
      try {
        if (this.closed || version !== this.version) return false
        await this.install(prepared, version)
      } finally {
        if (this.snapshot.controller !== prepared.controller) await prepared.materials.destroy()
      }
      return true
    })
    if (opened === true) this.rememberRoute(target)
    return opened === true
  }

  /**
   * The open session's document file is gone: take another file of the same type for it and reopen the session.
   * @returns {Promise<boolean>} whether the session got its document again.
   */
  async relink(file) {
    const sessionId = this.snapshot.activeSessionId
    const kind = this.snapshot.document?.kind
    if (!sessionId || !this.snapshot.document?.missing) return false
    if (documentKind(file) !== kind) {
      this.publish({ error: t('workbench.relinkWrongType') })
      return false
    }
    const relinked = await this.transition(async (version) => {
      await this.snapshot.controller?.checkpoint()
      const source = documentSource(file)
      await this.database.relink(sessionId, source.path ? source : { blob: new Blob([await file.arrayBuffer()], { type: DOCUMENT_MIME[kind] }) })
      const prepared = await this.prepare(sessionId)
      try {
        if (this.closed || version !== this.version) return false
        await this.install(prepared, version)
      } finally {
        if (this.snapshot.controller !== prepared.controller) await prepared.materials.destroy()
      }
      return !prepared.materials.view.missing
    })
    return relinked === true
  }

  /**
   * Create a session from one uploaded document and open it.
   * @returns {Promise<string|null>} the new session id.
   */
  async upload(file) {
    const kind = documentKind(file)
    if (!kind) {
      this.publish({ error: isLegacyOffice(file) ? t('workbench.legacyOffice') : t('workbench.unsupportedFile') })
      return null
    }
    const created = await this.transition(async (version) => {
      const fileBlob = new Blob([await file.arrayBuffer()], { type: DOCUMENT_MIME[kind] })
      const loaded = await this.dependencies.load(fileBlob, kind)
      let installed = false
      try {
        if (this.closed || version !== this.version) return null
        await this.snapshot.controller?.checkpoint()
        if (this.closed || version !== this.version) return null
        const session = newSession(file.name)
        const source = documentSource(file)
        const workspace = {
          sessionId: session.id,
          documentId: crypto.randomUUID(),
          fileName: file.name,
          fileType: kind,
          fileSize: fileBlob.size,
          totalPages: loaded.totalPages,
          currentPage: 1,
          filePath: source.path ?? null,
          fileMissing: false,
        }
        // Desktop: only the file's location is stored; the browser has no path and uploads a copy.
        await this.database.create(session, workspace, source.path ? source : { blob: fileBlob })
        loaded.materials.attach?.(session.id)
        // The server opens every new session with one conversation that shares the session id.
        const conversations = [{ id: session.id, createdAt: session.createdAt }]
        const controller = this.controller(session.id, { session, workspace, conversations, messages: [] }, loaded.materials)
        await this.install({ session, controller, materials: loaded.materials }, version)
        installed = this.snapshot.controller === controller
        await this.refresh()
        return session.id
      } finally {
        if (!installed) await loaded.materials.destroy()
      }
    })
    return created ?? null
  }

  async rename(sessionId, title) {
    await this.transition(async () => {
      await this.database.rename(sessionId, title)
      await this.refresh()
    })
  }

  /** @returns {Promise<boolean>} whether the removed session was the open one. */
  async remove(sessionId) {
    const result = await this.transition(async (version) => {
      const active = sessionId === this.snapshot.activeSessionId
      if (active) await this.snapshot.controller?.checkpoint()
      await this.database.remove(sessionId)
      if (active) await this.install(null, version)
      await this.refresh()
      return active
    })
    return result === true
  }

  async setPinned(sidebarPinned) {
    await this.transition(async () => {
      await this.database.pin(sidebarPinned)
      this.publish({ sidebarPinned })
    })
  }

  close() {
    this.closed = true
    this.version++
    this.refreshVersion++
    this.unsubscribe?.()
    this.unsubscribe = undefined
    void this.snapshot.controller?.flushPosition()
    void this.snapshot.controller?.stopAll()
    void this.materials?.destroy()
    this.materials = null
    this.snapshot = { ...this.snapshot, busy: false }
  }
}

/** Materials of a session whose document file is gone: the preview reports it, generating explains why it cannot run. */
function missingMaterials(workspace) {
  return {
    prepare: () => Promise.reject(new Error(t('workbench.documentMissing'))),
    destroy: () => {},
    view: { kind: workspace.fileType, missing: true, fileName: workspace.fileName, filePath: workspace.filePath },
  }
}
