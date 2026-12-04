/**
 * Electron main process: resolve the data directory, start the local server on 127.0.0.1 and show it in one window.
 *
 * The server is the same one used by `npm run dev`; the window only loads its origin. External links open in the
 * system browser, everything else (new windows, permissions, foreign navigation) is denied. The preload script gives
 * the page two capabilities: capturing a region of the window (the chat's screenshot button) and the result of the
 * startup check for a newer release (shown on the new-conversation page).
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, net, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { databasePath } from '@/server/db';
import { startServer, type RunningServer } from '@/server/index';
import { CAPTURE_CHANNEL, captureRegion } from './capture';
import { resolveDataDir } from './paths';
import { checkForUpdate, UPDATE_CHANNEL } from './update';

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
    running = await startServer({ dataDir, staticDir, port });
  } catch (error) {
    if (!port) throw error;
    running = await startServer({ dataDir, staticDir, port: 0 });
  }
  if (running.port !== port) writeFileSync(join(dataDir, PORT_FILE), String(running.port));
  return running;
}

function installMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' } as const] : []),
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openWindow(origin: string): void {
  window = new BrowserWindow({
    title: app.getName(),
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
    },
  });
  const isExternal = (url: string) => /^https?:/i.test(url) && !url.startsWith(`${origin}/`);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternal(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${origin}/`)) return;
    event.preventDefault();
    if (isExternal(url)) void shell.openExternal(url);
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => { window = null; });
  void window.loadURL(`${origin}/`);
}

/** The bridge answers only the app page itself (main frame of our window, served from our origin). */
function handleBridge(origin: string): void {
  const fromAppPage = (event: IpcMainInvokeEvent): boolean => {
    const frame = event.senderFrame;
    return Boolean(window && event.sender === window.webContents && frame && !frame.parent && frame.url.startsWith(`${origin}/`));
  };
  ipcMain.handle(CAPTURE_CHANNEL, (event, rect: unknown) => {
    if (!fromAppPage(event)) throw new Error('Capture is not allowed here.');
    return captureRegion(event.sender, rect);
  });
  // One request per launch, started before the window opens; every ask gets the same result.
  const update = checkForUpdate((url, init) => net.fetch(url, init), app.getVersion());
  ipcMain.handle(UPDATE_CHANNEL, (event) => (fromAppPage(event) ? update : null));
}

async function start(): Promise<void> {
  // Code blocks have a copy button; nothing else needs a permission.
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write');
  });
  installMenu();
  server = await launchServer();
  handleBridge(server.url);
  openWindow(server.url);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', (event) => {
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
