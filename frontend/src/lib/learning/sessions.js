import { t } from '@/i18n/Index.js'
import { LearningController } from './controller.js'
import { newSession } from '../storage/learning-store.js'
import { CHAT_PANEL, EXPLANATION_PANEL, panelPreferences } from '../layout/panels.js'
import { documentKind, isLegacyOffice } from '../documents/kinds.js'
import { documentSource } from '../documents/source.js'
import { translationSettings } from '../translation/languages.js'

/**
 * @typedef {{ prepare: Function, destroy(): Promise<void>|void, attach?(sessionId: string): void,
 *   view: { kind: 'pdf'|'pptx'|'docx'|'md' } & Record<string, unknown> }} MaterialHandle
 *   `attach`: the session the document belongs to is known (Markdown resolves its relative images through it).
 * @typedef {{ load(blob: Blob, kind: 'pdf'|'pptx'|'docx'|'md', fileName?: string): Promise<{ totalPages: number, materials: MaterialHandle } | null>, stream: Function }} SessionDependencies
 *   `load` returns null when the user cancels opening the document.
 */

/** An already localized document error, safe to display in any UI language. */
export class DocumentOpenError extends Error {}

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
      /** 'left'：侧栏在左侧；'top'：会话以顶栏标签显示（完全隐藏由 sidebarPinned = false 表示）。 */
      sidebarPosition: 'left',
      explanationPanel: panelPreferences(null, EXPLANATION_PANEL),
      chatPanel: panelPreferences(null, CHAT_PANEL),
      translation: translationSettings(null),
      /** Session open when the app was last left (null = the new-session page), read once at start-up. */
      lastSessionId: null,
      busy: false,
      /** 切换课件前正在等旧课件的在途生成自然结束与落库（界面保留旧视图并显示「等待完成」）。 */
      settling: false,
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
    // Retain failed layout writes so an explicit update retry can save them before exiting.
    this.failedLayoutWrites = new Map()
    this.updateHeld = false
    this.updateHold = null
    /** The route last stored for 「启动时恢复上次的会话」 (see rememberRoute). */
    this.remembered = null
    this.documentTasks = new Map()
    this.queue = Promise.resolve()
    this.getSnapshot = () => this.snapshot
    this.subscribe = (listener) => {
      this.listeners.add(listener)
      return () => { this.listeners.delete(listener) }
    }
    this.setExplanationPanel = (patch) => this.setPanel('explanationPanel', EXPLANATION_PANEL, patch)
    this.setChatPanel = (patch) => this.setPanel('chatPanel', CHAT_PANEL, patch)
    this.setTranslation = (patch) => this.saveLayout('translation', translationSettings({ ...this.snapshot.translation, ...patch }))
    /** 'left' | 'top'；其它值按左侧处理。 */
    this.setSidebarPosition = (sidebarPosition) => this.saveLayout('sidebarPosition', sidebarPosition === 'top' ? 'top' : 'left')
    // Reordering shares the transition queue with opens and closes, so a failed reorder cannot revive a closed tab.
    this.reorder = ids => this.transition(() => this.applyOrder(ids)).then(result => result === true)
  }

  registerDocumentTasks(sessionId, tasks) {
    this.documentTasks.set(sessionId, tasks)
    return () => { if (this.documentTasks.get(sessionId) === tasks) this.documentTasks.delete(sessionId) }
  }

  /** One side panel's preferences, clamped to its width range. */
  setPanel(key, spec, patch) {
    return this.saveLayout(key, panelPreferences({ ...this.snapshot[key], ...patch }, spec))
  }

  /** Layout preferences (side panels, translation settings, sidebar position) share one write queue; a failed write keeps what is on screen. */
  saveLayout(key, value) {
    if (this.closed || this.updateHeld || !this.snapshot.ready) return Promise.resolve()
    this.publish({ [key]: value })
    return this.queueLayoutWrite(() => {
      if (key === 'translation') return this.database.translation(value)
      if (key === 'sidebarPosition') return this.database.sidebarPosition(value)
      return this.database.panel(key, value)
    }, key)
  }

  queueLayoutWrite(write, key) {
    const writing = this.layoutWrites.then(write)
    this.layoutWrites = writing.then(() => {
      this.failedLayoutWrites.delete(key)
    }, () => {
      this.failedLayoutWrites.set(key, write)
      this.publish({ error: t('workbench.layoutSaveFailed') })
    })
    return this.layoutWrites
  }

  /** Every route the app settles on is stored, so 「启动时恢复上次的会话」 reopens where the app was closed. */
  rememberRoute(sessionId) {
    if (this.closed || sessionId === this.remembered) return
    this.remembered = sessionId
    void this.queueLayoutWrite(() => this.database.lastSession(sessionId), 'lastSessionId')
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
  async prepare(sessionId, replacement) {
    const data = await this.database.readSession(sessionId)
    if (data.workspace.fileMissing && !replacement) {
      const materials = missingMaterials(data.workspace)
      return { session: data.session, controller: this.controller(sessionId, data, materials), materials }
    }
    const blob = replacement ?? await this.database.readDocument(sessionId)
    const loaded = await this.dependencies.load(blob, data.workspace.fileType, replacement?.name ?? data.workspace.fileName)
    if (!loaded) return null
    if (this.closed) {
      await loaded.materials.destroy()
      return null
    }
    try {
      // Unlock the chosen file before replacing its stored location, so cancel leaves the old link intact.
      if (replacement) data.workspace = await this.database.relink(sessionId, documentSource(replacement))
      loaded.materials.attach?.(sessionId)
      if (loaded.totalPages !== data.workspace.totalPages) {
        await this.database.pages(sessionId, loaded.totalPages)
        data.workspace = {
          ...data.workspace, totalPages: loaded.totalPages, currentPage: Math.min(data.workspace.currentPage, loaded.totalPages),
        }
      }
      return { session: data.session, controller: this.controller(sessionId, data, loaded.materials), materials: loaded.materials }
    } catch (cause) {
      await loaded.materials.destroy()
      throw cause
    }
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

  /**
   * 优雅检查点：锁住旧课件、等它的在途生成自然结束并落库。期间 snapshot.settling 为 true，界面保留旧视图；
   * 保存失败会抛出，调用方据此不切换。
   */
  async settle(controller) {
    if (!controller) return
    this.publish({ settling: true })
    try {
      await Promise.all([
        controller.checkpoint({ graceful: true }),
        this.documentTasks.get(this.snapshot.activeSessionId)?.settle(),
      ])
    } finally {
      this.publish({ settling: false })
    }
  }

  /** Save the current session without closing it; later transitions wait until installation fails or exits. */
  prepareUpdate() {
    if (this.updateHold) return this.updateHold.ready
    if (this.closed || !this.snapshot.ready) return Promise.reject(new Error(t('updater.prepareFailed')))
    let release
    const released = new Promise(resolve => { release = resolve })
    const hold = { release, settled: false, cancelled: false, controller: null, tasks: null, ready: null }
    this.updateHold = hold
    // Only retry writes already known to have failed. Newly failing writes abort this attempt.
    for (const [key, write] of this.failedLayoutWrites) this.queueLayoutWrite(write, key)
    hold.ready = this.queue.then(async () => {
      if (this.closed || hold.cancelled) throw new Error(t('updater.prepareFailed'))
      this.updateHeld = true
      hold.controller = this.snapshot.controller
      hold.tasks = this.documentTasks.get(this.snapshot.activeSessionId)
      hold.controller?.setLocked(true)
      this.publish({ busy: true, settling: true, error: '' })
      // Keep the translation pause until both lanes settle, including when generation saving fails.
      const results = await Promise.allSettled([
        hold.controller?.checkpoint({ graceful: true }),
        hold.tasks?.settle(),
      ])
      await this.layoutWrites
      if (this.closed || hold.cancelled) throw new Error(t('updater.prepareFailed'))
      const failure = results.find(result => result.status === 'rejected')
      if (failure) throw failure.reason
      if (this.failedLayoutWrites.size) throw new Error(t('workbench.layoutSaveFailed'))
      hold.settled = true
      this.publish({ settling: false })
      return true
    }).catch(cause => {
      hold.settled = true
      this.resumeAfterUpdate()
      const error = cause instanceof Error ? cause : new Error(t('updater.prepareFailed'))
      this.publish({ error: error.message })
      throw error
    })
    // Preparation resolves for the installer, but later transitions remain queued, not discarded.
    this.queue = hold.ready.then(() => released, () => undefined)
    return hold.ready
  }

  /** Installation failed: unlock the current controller/translator and release queued transitions. */
  resumeAfterUpdate() {
    const hold = this.updateHold
    if (!hold) return
    hold.cancelled = true
    if (!hold.settled) return
    this.updateHold = null
    this.updateHeld = false
    hold.controller?.setLocked(false)
    if (!this.closed) {
      hold.tasks?.resume()
      this.publish({ busy: false, settling: false })
    }
    hold.release()
  }

  /** Save the complete tab order; only publish the server result, never a stale rollback snapshot. */
  async applyOrder(ids) {
    if (this.closed || !this.snapshot.ready) return false
    const current = this.snapshot.sessions.map(session => session.id)
    const known = new Set(current)
    const ordered = [...new Set(ids)].filter(id => known.has(id))
    const selected = new Set(ordered)
    for (const id of current) if (!selected.has(id)) ordered.push(id)
    const version = ++this.refreshVersion
    const sessions = await this.database.reorder(ordered)
    if (this.closed) return false
    if (version === this.refreshVersion) this.publish({ sessions })
    else await this.refresh()
    return true
  }

  /**
   * Runs one storage transition after the previous one finished (route changes may arrive while an
   * upload is still being saved). Resolves to the action's result, or undefined when it failed.
   */
  transition(action) {
    if (this.closed) return Promise.resolve(undefined)
    const run = this.queue.then(() => this.runTransition(action))
    this.queue = run.catch(() => undefined)
    return run
  }

  async runTransition(action) {
    if (this.closed) return undefined
    const version = ++this.version
    const controller = this.snapshot.controller
    const documentTasks = this.documentTasks.get(this.snapshot.activeSessionId)
    controller?.setLocked(true)
    this.publish({ busy: true, error: '' })
    try {
      return await action(version)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : ''
      this.publish({ error: cause instanceof DocumentOpenError || /[\u3400-\u9fff]/.test(message) ? message : t('workbench.storageFailed') })
      return undefined
    } finally {
      controller?.setLocked(false)
      this.snapshot.controller?.setLocked(false)
      if (this.snapshot.controller === controller) documentTasks?.resume()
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
        sidebarPosition: settings.sidebarPosition === 'top' ? 'top' : 'left',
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
   * @returns {Promise<boolean|null>} false on failure, null on user cancellation.
   */
  async open(sessionId) {
    const target = sessionId ?? null
    const opened = !this.snapshot.busy && target === this.snapshot.activeSessionId ? true : await this.transition(async (version) => {
      if (target === this.snapshot.activeSessionId) return true
      // 切换不打断生成：等当前课件在途的讲解/回答自然结束并落库；保存失败则保留当前会话。
      await this.settle(this.snapshot.controller)
      if (!target) {
        await this.install(null, version)
        return true
      }
      const prepared = await this.prepare(target)
      if (!prepared) return this.closed ? false : null
      try {
        if (this.closed || version !== this.version) return false
        await this.install(prepared, version)
      } finally {
        if (this.snapshot.controller !== prepared.controller) await prepared.materials.destroy()
      }
      return true
    })
    if (opened === true) this.rememberRoute(target)
    return opened === undefined ? false : opened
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
      await this.settle(this.snapshot.controller)
      const prepared = await this.prepare(sessionId, file)
      if (!prepared) return false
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
   * @param {File} file
   * @param {{ path: string } | { blob: Blob }} [source] where the courseware lives: the desktop path (recorded, not
   *   copied) or the bytes to store in the data directory; defaults to what the preload bridge reports for `file`.
   * @returns {Promise<string|null>} the new session id.
   */
  async upload(file, source = documentSource(file)) {
    const kind = documentKind(file)
    if (!kind) {
      this.publish({ error: isLegacyOffice(file) ? t('workbench.legacyOffice') : t('workbench.unsupportedFile') })
      return null
    }
    const document = source?.path ? { path: source.path } : { blob: source?.blob ?? file }
    const created = await this.transition(async (version) => {
      // The picked file is itself a Blob: render it directly instead of copying its bytes first.
      const loaded = await this.dependencies.load(file, kind)
      if (!loaded) return null
      let installed = false
      try {
        if (this.closed || version !== this.version) return null
        // 替换当前课件也不打断生成：等它的回答自然结束并落库；保存失败则保留当前会话。
        await this.settle(this.snapshot.controller)
        if (this.closed || version !== this.version) return null
        const session = newSession(titleFor(file.name))
        const workspace = {
          sessionId: session.id,
          documentId: crypto.randomUUID(),
          fileName: file.name,
          fileType: kind,
          fileSize: file.size,
          totalPages: loaded.totalPages,
          currentPage: 1,
          filePath: document.path ?? null,
          fileMissing: false,
        }
        // Desktop: only the file's location is stored; the browser has no path and uploads a copy.
        await this.database.create(session, workspace, document)
        if (kind === 'pdf') loaded.materials.view.initialOpen = true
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
    this.updateHeld = false
    this.updateHold?.release()
    this.updateHold = null
    this.version++
    this.refreshVersion++
    this.unsubscribe?.()
    this.unsubscribe = undefined
    void this.snapshot.controller?.flushPosition()
    void this.snapshot.controller?.stopAll()
    void this.materials?.destroy()
    this.materials = null
    this.documentTasks.clear()
    this.snapshot = { ...this.snapshot, busy: false, settling: false }
  }
}

/** 会话标题取课件文件名，最多 80 个 Unicode 码点（服务端同口径）；磁盘上的 fileName 保留完整名字。 */
function titleFor(name) {
  return Array.from(String(name ?? '')).slice(0, 80).join('')
}

/** Materials of a session whose document file is gone: the preview reports it, generating explains why it cannot run. */
function missingMaterials(workspace) {
  return {
    prepare: () => Promise.reject(new Error(t('workbench.documentMissing'))),
    destroy: () => {},
    view: { kind: workspace.fileType, missing: true, fileName: workspace.fileName, filePath: workspace.filePath },
  }
}
