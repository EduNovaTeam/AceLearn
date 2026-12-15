/**
 * Electron main process: start the local server on 127.0.0.1 and own the reader, settings and search windows.
 *
 * The server is the same one used by `npm run dev`; the window only loads its origin. External links open in the
 * system browser, everything else (new windows, permissions, foreign navigation) is denied. The preload script gives
 * the page narrow, origin-checked capabilities for screenshots, OS document opens and explicit update actions.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, net, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type OpenDialogOptions } from 'electron';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { databasePath } from '@/server/db';
import { startServer, type RunningServer } from '@/server/index';
import { NativeOpenRegistry } from '@/server/native-open';
import { CAPTURE_CHANNEL, captureRegion } from './capture';
import { desktopExecutable, installLinuxDesktopIntegration, removeLinuxDesktopIntegration } from './desktop-integration';
import { createInstalledUpdateService } from './installed-update';
import { NATIVE_OPEN_ACK_CHANNEL, NATIVE_OPEN_AVAILABLE_CHANNEL, NATIVE_OPEN_DIALOG_CHANNEL, NATIVE_OPEN_PENDING_CHANNEL } from './native-open-protocol';
import { queueDocumentArguments } from './native-open';
import { resolveDataDir } from './paths';
import { OPEN_SEARCH_CHANNEL, OPEN_SETTINGS_CHANNEL, SYSTEM_LANGUAGES_ARG } from './window-protocol';
import { checkForUpdate, UPDATE_CHANNEL } from './update';
import { UPDATE_DOWNLOAD_CHANNEL, UPDATE_GET_STATE_CHANNEL, UPDATE_INSTALL_CHANNEL, UPDATE_STATE_CHANNEL } from './update-protocol';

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
  window.webContents.send(NATIVE_OPEN_AVAILABLE_CHANNEL, nativeOpen.pending());
}

/** 登记已归一化的绝对路径；新增时才通知页面。 */
function queueDocuments(paths: readonly string[]): void {
  let added = false;
  for (const path of paths) if (nativeOpen.add(path)) added = true;
  if (added) notifyDocuments();
}

function queueArguments(argv: readonly string[], workingDirectory?: string): void {
  const added = queueDocumentArguments(nativeOpen, argv, { cwd: workingDirectory || process.cwd() });
  if (added.length > 0) notifyDocuments();
}

function focusWindow(target = window): void {
  if (!target) return;
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
}

/** 反馈文案跟随设置里的界面语言（auto 时跟随系统）。 */
function feedbackLanguage(): 'zh' | 'en' {
  const preference = server?.settings.get().language ?? 'auto';
  if (preference === 'en') return 'en';
  if (preference === 'zh-CN') return 'zh';
  return /^en/i.test(app.getLocale()) ? 'en' : 'zh';
}

function localized(zh: string, en: string): string {
  return feedbackLanguage() === 'en' ? en : zh;
}

function showFeedback(type: 'info' | 'error', zh: string, en: string): void {
  const options = { type, message: localized(zh, en), buttons: ['OK'] };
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
  const options: OpenDialogOptions = {
    title: localized('打开课件', 'Open courseware'),
    buttonLabel: localized('打开', 'Open'),
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: localized('课件', 'Courseware'), extensions: ['pdf', 'pptx', 'docx', 'md', 'markdown'] }],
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
    showFeedback('info',
      '桌面集成只在打包版本可用。请从 AppImage 或安装包运行后再试。',
      'Desktop integration is available in packaged builds. Run the AppImage or installer and try again.');
    return;
  }
  try {
    const result = installLinuxDesktopIntegration({
      env: process.env,
      executable,
      dataDir,
      iconSource: join(process.resourcesPath, 'icon.png'),
    });
    showFeedback('info',
      `桌面集成已安装：${result.desktopFile}\n文件管理器的「打开方式」会出现 AceLearn；默认程序未被修改。`,
      `Desktop integration installed: ${result.desktopFile}\nAceLearn now appears in the file manager's "Open with"; your default apps were not changed.`);
  } catch (error) {
    showFeedback('error',
      `无法安装桌面集成：${error instanceof Error ? error.message : String(error)}`,
      `Could not install desktop integration: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function removeDesktopIntegration(): Promise<void> {
  if (process.platform !== 'linux') return;
  try {
    if (removeLinuxDesktopIntegration({ env: process.env })) {
      showFeedback('info',
        '已移除 AceLearn 的桌面集成；默认程序没有改动。',
        'AceLearn desktop integration removed; your default apps were not changed.');
    } else {
      showFeedback('info',
        '没有找到 AceLearn 安装的桌面集成，未改动任何文件。',
        'No AceLearn desktop integration was installed; nothing was changed.');
    }
  } catch (error) {
    showFeedback('error',
      `无法移除桌面集成：${error instanceof Error ? error.message : String(error)}`,
      `Could not remove desktop integration: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function installMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' } as const] : []),
    {
      label: '文件 / File',
      submenu: [
        { label: '打开… / Open…', click: () => void openDocumentsFromDialog() },
        ...(process.platform === 'linux' ? [
          { type: 'separator' as const },
          { label: '安装桌面集成 / Install Desktop Integration', click: () => void installDesktopIntegration() },
          { label: '移除桌面集成 / Remove Desktop Integration', click: () => void removeDesktopIntegration() },
        ] : []),
      ],
    },
    { role: 'editMenu' },
    // Electron's default zoom accelerators resize the whole interface. The reader handles zoom on its preview only.
    { role: 'viewMenu', submenu: [
      { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' },
      { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const windowSizes = {
  reader: { width: 1440, height: 900, minWidth: 1024, minHeight: 640 },
  settings: { width: 820, height: 640, minWidth: 640, minHeight: 360 },
  search: { width: 640, height: 520, minWidth: 380, minHeight: 240 },
};

function createWindow(origin: string, page: 'reader' | AuxiliaryPage): BrowserWindow {
  const path = page === 'reader' ? '/' : `/${page}`;
  const target = new BrowserWindow({
    title: page === 'reader' ? app.getName() : page === 'settings' ? localized('设置', 'Settings') : localized('搜索会话', 'Search sessions'),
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
  ipcMain.handle(CAPTURE_CHANNEL, (event, rect: unknown) => {
    if (!fromAppPage(event)) throw new Error('Capture is not allowed here.');
    return captureRegion(event.sender, rect);
  });
  // One check per launch; installed builds share the NSIS result instead of making a second REST request.
  const update = installedUpdate.supported
    ? installedUpdate.check()
    : checkForUpdate((url, init) => net.fetch(url, init), app.getVersion());
  ipcMain.handle(UPDATE_CHANNEL, (event) => (fromAppPage(event) ? update : null));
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
  installMenu();
  server = await launchServer();
  handleBridge(server.url);
  window = createWindow(server.url, 'reader');
  window.once('closed', () => {
    window = null;
    for (const child of Object.values(auxiliary)) child.close();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // macOS delivers Finder double-clicks here, possibly before the app is ready; the queue keeps them until the page asks.
  app.on('open-file', (event, path) => {
    event.preventDefault();
    queueDocuments([path]);
    focusWindow();
  });
  // Cold start (packaged app: argv[0] is the executable; dev: argv[1] is the app path and is ignored as a directory).
  queueArguments(process.argv);
  app.on('second-instance', (_event, argv, workingDirectory) => {
    queueArguments(argv, workingDirectory);
    focusWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', (event) => {
    nativeOpen.clear();
    ipcMain.removeHandler(OPEN_SETTINGS_CHANNEL);
    ipcMain.removeHandler(OPEN_SEARCH_CHANNEL);
    ipcMain.removeHandler(NATIVE_OPEN_DIALOG_CHANNEL);
    ipcMain.removeHandler(NATIVE_OPEN_PENDING_CHANNEL);
    ipcMain.removeHandler(NATIVE_OPEN_ACK_CHANNEL);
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
    dialog.showErrorBox(app.getName(), `启动失败 / Failed to start:\n${error instanceof Error ? error.message : String(error)}\n\n${dataDir}`);
    app.exit(1);
  });
}
