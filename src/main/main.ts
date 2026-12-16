/**
 * Electron main process: start the local server on 127.0.0.1 and own the reader, settings and search windows.
 *
 * The server is the same one used by `npm run dev`; the window only loads its origin. External links open in the
 * system browser, everything else (new windows, permissions, foreign navigation) is denied. The preload script gives
 * the page narrow, origin-checked capabilities for screenshots, OS document opens and explicit update actions.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, net, session, shell, type IpcMainInvokeEvent, type OpenDialogOptions } from 'electron';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { databasePath } from '@/server/db';
import { startServer, type RunningServer } from '@/server/index';
import { NativeOpenRegistry } from '@/server/native-open';
import { CAPTURE_CHANNEL, captureRegion } from './capture';
import { desktopExecutable, installLinuxDesktopIntegration, removeLinuxDesktopIntegration } from './desktop-integration';
import { createInstalledUpdateService } from './installed-update';
import { nativeLanguage, nativeMenu, nativeMessages, type NativeLanguage, type NativeMessage } from './native-menu';
import { NATIVE_OPEN_ACK_CHANNEL, NATIVE_OPEN_AVAILABLE_CHANNEL, NATIVE_OPEN_DIALOG_CHANNEL, NATIVE_OPEN_PENDING_CHANNEL } from './native-open-protocol';
import { documentArguments, secondInstanceDocuments } from './native-open';
import { resolveDataDir } from './paths';
import { MENU_LANGUAGE_CHANNEL, OPEN_SEARCH_CHANNEL, OPEN_SETTINGS_CHANNEL, SYSTEM_LANGUAGES_ARG } from './window-protocol';
import { checkForUpdate, UPDATE_CHANNEL } from './update';
import { UPDATE_DISMISS_CHANNEL, UPDATE_DOWNLOAD_CHANNEL, UPDATE_GET_STATE_CHANNEL, UPDATE_INSTALL_CHANNEL, UPDATE_STATE_CHANNEL } from './update-protocol';

const PORT_FILE = 'port';

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

const { dataDir } = resolveDataDir({
  argv: process.argv, env: process.env, execPath: process.execPath, platform: process.platform,
  isPackaged: app.isPackaged, defaultDir: app.getPath('userData'), isDirectory,
  hasDatabase: dir => existsSync(databasePath(dir)),
});
mkdirSync(dataDir, { recursive: true });
// Keep everything (our database and Chromium's profile) inside the chosen data directory, so portable mode writes
// nothing to the user profile.
app.setPath('userData', dataDir);
app.setPath('sessionData', join(dataDir, 'browser'));

let server: RunningServer | null = null;
let window: BrowserWindow | null = null;
type AuxiliaryPage = 'settings' | 'search';
const auxiliary: Partial<Record<AuxiliaryPage, BrowserWindow>> = {};
/** 安装版更新：启动时检查一次，页面同意后才下载并安装；其他构建不提供。 */
const installedUpdate = createInstalledUpdateService({
  platform: process.platform,
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  execPath: process.execPath,
  dataDir,
  language: () => feedbackLanguage(),
  onState: state => {
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
    window.webContents.send(UPDATE_STATE_CHANNEL, state);
  },
});
/** 主进程收到的系统文档（命令行、第二实例、macOS open-file、File→Open），页面按随机 id 消费。 */
const nativeOpen = new NativeOpenRegistry();

function notifyDocuments(): void {
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send(NATIVE_OPEN_AVAILABLE_CHANNEL);
}

/** 登记已归一化的绝对路径；新增时才通知页面。 */
function queueDocuments(paths: readonly string[]): void {
  let added = false;
  for (const path of paths) if (nativeOpen.add(path)) added = true;
  if (added) notifyDocuments();
}

function focusWindow(target = window): void {
  if (!target) return;
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
}

let menuLanguage: NativeLanguage | undefined;

function feedbackLanguage(locale: string = menuLanguage ?? app.getLocale()): NativeLanguage {
  return nativeLanguage(server?.settings.get().language ?? 'auto', locale);
}

function showFeedback(type: 'info' | 'error', key: NativeMessage, detail?: string): void {
  const t = nativeMessages(feedbackLanguage());
  const options = { type, message: t(key, detail), buttons: [t('ok')] };
  void (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
}

/**
 * The page origin includes the port, and the renderer's localStorage (theme/language cache for the first paint) is
 * per origin, so reuse the last port when it is free.
 */
function preferredPort(): number {
  try {
    const port = Number(readFileSync(join(dataDir, PORT_FILE), 'utf8').trim());
    return Number.isInteger(port) && port > 1024 && port < 65536 ? port : 0;
  } catch {
    return 0;
  }
}

async function launchServer(): Promise<RunningServer> {
  const staticDir = join(app.getAppPath(), 'frontend', 'dist');
  const port = preferredPort();
  let running: RunningServer;
  try {
    running = await startServer({ dataDir, staticDir, port, nativeOpen });
  } catch (error) {
    if (!port) throw error;
    running = await startServer({ dataDir, staticDir, port: 0, nativeOpen });
  }
  if (running.port !== port) writeFileSync(join(dataDir, PORT_FILE), String(running.port));
  return running;
}

async function openDocumentsFromDialog(): Promise<void> {
  const t = nativeMessages(feedbackLanguage());
  const options: OpenDialogOptions = {
    title: t('openTitle'),
    buttonLabel: t('open'),
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: t('courseware'), extensions: ['pdf', 'pptx', 'docx', 'md', 'markdown'] }],
  };
  let result;
  try {
    result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  } catch (error) {
    console.warn('[native-open] open dialog failed:', error);
    return;
  }
  if (result.canceled) return;
  queueDocuments(result.filePaths);
  focusWindow();
}

async function installDesktopIntegration(): Promise<void> {
  if (process.platform !== 'linux') return;
  const executable = desktopExecutable(process.env, process.execPath, app.isPackaged);
  if (!executable) {
    showFeedback('info', 'packagedOnly');
    return;
  }
  try {
    const result = installLinuxDesktopIntegration({
      env: process.env,
      executable,
      dataDir,
      iconSource: join(process.resourcesPath, 'icon.png'),
    });
    showFeedback('info', 'installed', result.desktopFile);
  } catch (error) {
    showFeedback('error', 'installFailed', error instanceof Error ? error.message : String(error));
  }
}

async function removeDesktopIntegration(): Promise<void> {
  if (process.platform !== 'linux') return;
  try {
    showFeedback('info', removeLinuxDesktopIntegration({ env: process.env }) ? 'removed' : 'notInstalled');
  } catch (error) {
    showFeedback('error', 'removeFailed', error instanceof Error ? error.message : String(error));
  }
}

function installMenu(language = feedbackLanguage()): void {
  if (language === menuLanguage) return;
  const template = nativeMenu(language, process.platform, {
    open: openDocumentsFromDialog, install: installDesktopIntegration, remove: removeDesktopIntegration,
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  menuLanguage = language;
}

const windowSizes = {
  reader: { width: 1440, height: 900, minWidth: 1024, minHeight: 640 },
  settings: { width: 820, height: 640, minWidth: 640, minHeight: 360 },
  search: { width: 640, height: 520, minWidth: 380, minHeight: 240 },
};

function createWindow(origin: string, page: 'reader' | AuxiliaryPage): BrowserWindow {
  const path = page === 'reader' ? '/' : `/${page}`;
  const t = nativeMessages(menuLanguage ?? feedbackLanguage());
  const target = new BrowserWindow({
    title: page === 'reader' ? app.getName() : t(page),
    ...windowSizes[page],
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: page === 'reader' ? join(import.meta.dirname, 'preload.cjs') : undefined,
      additionalArguments: page === 'reader' ? [SYSTEM_LANGUAGES_ARG + app.getPreferredSystemLanguages().join(',')] : undefined,
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
    },
  });
  const isExternal = (url: string) => /^https?:/i.test(url) && !url.startsWith(`${origin}/`);
  target.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternal(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  target.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${origin}/`)) {
      const destination = new URL(url).pathname;
      if (destination === path || (page === 'reader' && destination.startsWith('/read/'))) return;
    }
    event.preventDefault();
    if (isExternal(url)) void shell.openExternal(url);
  });
  target.once('ready-to-show', () => target.show());
  void target.loadURL(origin + path);
  return target;
}

function openAuxiliary(origin: string, page: AuxiliaryPage): void {
  const existing = auxiliary[page];
  if (existing) return focusWindow(existing);
  const child = createWindow(origin, page);
  auxiliary[page] = child;
  child.once('closed', () => {
    delete auxiliary[page];
    if (page === 'search' && window && !window.isDestroyed()) focusWindow();
  });
}

/** The bridge answers only the app page itself (main frame of our window, served from our origin). */
function handleBridge(origin: string): void {
  const fromAppPage = (event: IpcMainInvokeEvent): boolean => {
    const frame = event.senderFrame;
    return Boolean(window && event.sender === window.webContents && frame && !frame.parent && frame.url.startsWith(`${origin}/`));
  };
  ipcMain.handle(NATIVE_OPEN_DIALOG_CHANNEL, (event) => {
    if (fromAppPage(event)) return openDocumentsFromDialog();
  });
  ipcMain.handle(OPEN_SETTINGS_CHANNEL, (event) => {
    if (fromAppPage(event)) openAuxiliary(origin, 'settings');
  });
  ipcMain.handle(OPEN_SEARCH_CHANNEL, (event) => {
    if (fromAppPage(event)) openAuxiliary(origin, 'search');
  });
  ipcMain.handle(MENU_LANGUAGE_CHANNEL, (event, locale: unknown) => {
    if (fromAppPage(event) && (locale === 'zh-CN' || locale === 'en')) installMenu(feedbackLanguage(locale));
  });
  ipcMain.handle(CAPTURE_CHANNEL, (event, rect: unknown) => {
    if (!fromAppPage(event)) throw new Error('Capture is not allowed here.');
    return captureRegion(event.sender, rect);
  });
  // One check per launch; installed builds share the NSIS result instead of making a second REST request.
  let update = installedUpdate.supported
    ? installedUpdate.check()
    : checkForUpdate((url, init) => net.fetch(url, init), app.getVersion());
  ipcMain.handle(UPDATE_CHANNEL, (event) => (fromAppPage(event) ? update : null));
  ipcMain.handle(UPDATE_DISMISS_CHANNEL, (event) => {
    if (!fromAppPage(event)) throw new Error('Update dismissal is not allowed here.');
    installedUpdate.dismiss();
    update = Promise.resolve(null);
  });
  ipcMain.handle(UPDATE_GET_STATE_CHANNEL, (event) => (fromAppPage(event) ? installedUpdate.getState() : null));
  ipcMain.handle(UPDATE_DOWNLOAD_CHANNEL, (event) => {
    if (!fromAppPage(event)) throw new Error('Update download is not allowed here.');
    return installedUpdate.download();
  });
  ipcMain.handle(UPDATE_INSTALL_CHANNEL, (event) => {
    if (!fromAppPage(event)) throw new Error('Update installation is not allowed here.');
    return installedUpdate.install();
  });
  ipcMain.handle(NATIVE_OPEN_PENDING_CHANNEL, (event) => (fromAppPage(event) ? nativeOpen.pending() : []));
  ipcMain.handle(NATIVE_OPEN_ACK_CHANNEL, (event, id: unknown) => {
    if (!fromAppPage(event)) throw new Error('Document acknowledgement is not allowed here.');
    if (typeof id === 'string') nativeOpen.acknowledge(id);
  });
}

async function start(): Promise<void> {
  // Code blocks have a copy button; nothing else needs a permission.
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write');
  });
  server = await launchServer();
  installMenu();
  handleBridge(server.url);
  window = createWindow(server.url, 'reader');
  window.once('closed', () => {
    window = null;
    for (const child of Object.values(auxiliary)) child.close();
  });
}

// Chromium rewrites second-instance argv (including trimming filename whitespace on Linux).
// Resolve only document arguments in the launching process, which still has the original argv and cwd.
const documents = documentArguments(process.argv);
if (!app.requestSingleInstanceLock({ documents })) {
  app.quit();
} else {
  // macOS delivers Finder double-clicks here, possibly before the app is ready; the queue keeps them until the page asks.
  app.on('open-file', (event, path) => {
    event.preventDefault();
    queueDocuments([path]);
    focusWindow();
  });
  queueDocuments(documents);
  app.on('second-instance', (_event, argv, workingDirectory, data) => {
    queueDocuments(secondInstanceDocuments(data, argv, workingDirectory));
    focusWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', (event) => {
    nativeOpen.clear();
    ipcMain.removeHandler(OPEN_SETTINGS_CHANNEL);
    ipcMain.removeHandler(OPEN_SEARCH_CHANNEL);
    ipcMain.removeHandler(MENU_LANGUAGE_CHANNEL);
    ipcMain.removeHandler(CAPTURE_CHANNEL);
    ipcMain.removeHandler(NATIVE_OPEN_DIALOG_CHANNEL);
    ipcMain.removeHandler(NATIVE_OPEN_PENDING_CHANNEL);
    ipcMain.removeHandler(NATIVE_OPEN_ACK_CHANNEL);
    ipcMain.removeHandler(UPDATE_CHANNEL);
    ipcMain.removeHandler(UPDATE_DISMISS_CHANNEL);
    ipcMain.removeHandler(UPDATE_GET_STATE_CHANNEL);
    ipcMain.removeHandler(UPDATE_DOWNLOAD_CHANNEL);
    ipcMain.removeHandler(UPDATE_INSTALL_CHANNEL);
    if (!server) return;
    event.preventDefault();
    const running = server;
    server = null;
    // Quit again from a later task: the close can finish inside this will-quit callback's microtask drain, while
    // Electron still counts the first quit as in progress and would ignore an immediate app.quit().
    void running.close().finally(() => setImmediate(() => app.quit()));
  });
  app.whenReady().then(start).catch((error: unknown) => {
    const t = nativeMessages(menuLanguage ?? nativeLanguage('auto', app.getLocale()));
    dialog.showErrorBox(app.getName(), t('startupFailed', `${error instanceof Error ? error.message : String(error)}\n\n${dataDir}`));
    app.exit(1);
  });
}
