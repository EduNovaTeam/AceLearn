/** Windows NSIS installs only: one stable-release check, explicit download consent, then a visible installer. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NsisUpdater } from 'electron-updater';
import type { InstallOptions } from 'electron-updater/out/BaseUpdater';
import type { AvailableUpdate } from './update';
import type { InstallUpdateError, InstallUpdateState, UpdateStateListener } from './update-protocol';

export const NSIS_MARKER = 'acelearn-nsis';
export type UpdateLanguage = 'zh' | 'en';

/** Keep NsisUpdater's verified download/cache, but never quit before its installer has actually spawned. */
export class InstalledNsisUpdater extends NsisUpdater {
  private launch: Promise<boolean> | null = null;

  override async quitAndInstall(): Promise<void> {
    if (this.quitAndInstallCalled) return;
    try {
      if (!this.install(false, false) || !this.launch || !await this.launch) {
        throw new Error('Update installation failed.');
      }
    } catch (error) {
      this.quitAndInstallCalled = false;
      throw error;
    }
    // The main process's will-quit handler still closes the local server before the final quit.
    setImmediate(() => this.app.quit());
  }

  protected override doInstall(options: InstallOptions): boolean {
    const installer = this.installerPath;
    if (!installer) return false;
    const args = ['--updated'];
    // UAC elevation can replace the environment. Carry the same main-owned values on argv as well.
    const profile = process.env['DECKRUSH_UPDATE_DATA_DIR'];
    const language = process.env['DECKRUSH_UPDATE_LANGUAGE'];
    if (profile) args.push(`--acelearn-update-data-dir=${profile}`);
    if (language) args.push(`--acelearn-update-language=${language}`);
    if (this.installDirectory) args.push(`/D=${this.installDirectory}`);
    const elevated = () => this.spawnLog(join(process.resourcesPath, 'elevate.exe'), [installer, ...args]);
    this.launch = options.isAdminRightsRequired ? elevated() : this.spawnLog(installer, args).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EACCES' || error.code === 'UNKNOWN') return elevated();
      throw error;
    });
    return true;
  }

  protected override spawnLog(command: string, args: string[] = []): Promise<boolean> {
    const { promise, resolve, reject } = Promise.withResolvers<boolean>();
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(true); });
    } catch (error) {
      reject(error);
    }
    return promise;
  }
}

/** Minimal dependency seam; all download verification remains inside NsisUpdater. */
export interface InstalledUpdater {
  readonly netSession: { webRequest: Pick<Electron.WebRequest, 'onBeforeSendHeaders'> };
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  disableDifferentialDownload: boolean;
  disableWebInstaller: boolean;
  installDirectory?: string;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'download-progress', listener: (info: { percent: number }) => void): unknown;
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void | Promise<void>;
}

export interface UpdateGateInput {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  resourcesPath: string;
  env: NodeJS.ProcessEnv;
  markerExists?: (path: string) => boolean;
}

export interface InstalledUpdateOptions extends Omit<UpdateGateInput, 'env'> {
  execPath: string;
  dataDir: string;
  language: () => UpdateLanguage;
  env?: NodeJS.ProcessEnv;
  updater?: InstalledUpdater;
  onState?: UpdateStateListener;
}

export function isInstalledUpdateSupported(input: UpdateGateInput): boolean {
  return input.isPackaged && input.platform === 'win32'
    && !input.env['PORTABLE_EXECUTABLE_DIR'] && !input.env['PORTABLE_EXECUTABLE_FILE']
    && (input.markerExists ?? existsSync)(join(input.resourcesPath, NSIS_MARKER));
}

export function updateLanguageCode(language: UpdateLanguage): '2052' | '1033' {
  return language === 'en' ? '1033' : '2052';
}

export class InstalledUpdateService {
  readonly supported: boolean;
  private readonly updater: InstalledUpdater | null;
  private readonly env: NodeJS.ProcessEnv;
  private state: InstallUpdateState = { revision: 0, status: 'idle' };
  private checkPromise: Promise<AvailableUpdate | null> | null = null;
  private downloadPromise: Promise<void> | null = null;
  private installing = false;

  constructor(private readonly options: InstalledUpdateOptions) {
    this.env = options.env ?? process.env;
    this.supported = isInstalledUpdateSupported({ ...options, env: this.env });
    // In particular, do not instantiate any updater on macOS, Linux, dev or portable builds.
    this.updater = this.supported ? options.updater ?? new InstalledNsisUpdater({
      provider: 'github', owner: 'EduNovaTeam', repo: 'AceLearn', private: false,
    }) : null;
    const updater = this.updater;
    if (!updater) return;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.autoRunAppAfterInstall = false; // Only the native Finish button starts the new app.
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.disableDifferentialDownload = true;
    updater.disableWebInstaller = true;
    updater.installDirectory = dirname(options.execPath);
    updater.on('error', () => {
      // Download/check promises report their own failure. Installation can also report an event.
      if (this.installing) this.fail('install');
    });
    updater.on('download-progress', ({ percent }) => {
      if (this.state.status === 'downloading' && Number.isFinite(percent)) {
        this.set({ percent: Math.max(0, Math.min(100, percent)) });
      }
    });
  }

  getState(): InstallUpdateState | null {
    return this.supported ? { ...this.state } : null;
  }

  /** Also supplies the legacy notice result, avoiding a second GitHub startup request. */
  check(): Promise<AvailableUpdate | null> {
    if (!this.updater || this.state.status === 'dismissed') return Promise.resolve(null);
    if (!this.checkPromise) this.checkPromise = this.runCheck(this.updater);
    return this.checkPromise;
  }

  /** A failed renderer checkpoint leaves the verified package in `downloaded`. Never replay it after Later. */
  dismiss(): void {
    const { status } = this.state;
    if (status === 'available' || status === 'downloaded' || status === 'error') {
      this.set({ status: 'dismissed', percent: undefined, error: undefined });
    }
  }

  download(): Promise<void> {
    const updater = this.updater;
    if (this.state.status === 'dismissed') return Promise.reject(new Error('Update dismissed.'));
    if (!updater) return Promise.resolve();
    if (this.downloadPromise) return this.downloadPromise;
    if (this.state.status !== 'available' && !(this.state.status === 'error' && this.state.error === 'download')) {
      return Promise.resolve();
    }
    this.set({ status: 'downloading', percent: 0, error: undefined });
    this.downloadPromise = Promise.resolve().then(() => updater.downloadUpdate()).then(() => {
      // update-downloaded fires before executeDownload finishes cache work; await the whole operation.
      this.downloadPromise = null;
      this.set({ status: 'downloaded', percent: 100, error: undefined });
    }, () => {
      this.downloadPromise = null;
      this.fail('download');
      // Never serialize upstream errors (which may contain local paths or signed URLs) over IPC.
      throw new Error('Update download failed.');
    });
    return this.downloadPromise;
  }

  async install(): Promise<void> {
    const updater = this.updater;
    // A successful IPC reply keeps the reader locked until quit. A stale request must release it instead.
    if (this.state.status === 'dismissed') throw new Error('Update dismissed.');
    if (!updater || this.installing) return;
    if (this.state.status !== 'downloaded' && !(this.state.status === 'error' && this.state.error === 'install')) return;
    this.installing = true;
    this.set({ status: 'installing', error: undefined });
    try {
      this.env['DECKRUSH_UPDATE_DATA_DIR'] = this.options.dataDir;
      this.env['DECKRUSH_UPDATE_LANGUAGE'] = updateLanguageCode(this.options.language());
      await updater.quitAndInstall(false, false);
      if (this.state.error === 'install') throw new Error('Update installation failed.');
    } catch {
      this.installing = false;
      this.fail('install');
      throw new Error('Update installation failed.');
    }
  }

  private async runCheck(updater: InstalledUpdater): Promise<AvailableUpdate | null> {
    this.set({ status: 'checking' });
    try {
      // electron-updater adds a persistent rollout UUID after merging provider headers. Strip it at the
      // network boundary of its own session, including redirects. If setup fails, don't issue the check.
      updater.netSession.webRequest.onBeforeSendHeaders(({ requestHeaders }, respond) => {
        for (const name in requestHeaders) {
          if (name.toLowerCase() === 'x-user-staging-id') delete requestHeaders[name];
        }
        respond({ requestHeaders });
      });
      const result = await updater.checkForUpdates();
      if (result?.isUpdateAvailable) {
        const version = result.updateInfo.version;
        this.set({ status: 'available', version });
        return { version, url: `https://github.com/EduNovaTeam/AceLearn/releases/tag/v${version}`, installable: true };
      }
    } catch { /* Startup checks remain quiet and are not retried until the next launch. */ }
    this.set({ status: 'idle' });
    return null;
  }

  private fail(error: InstallUpdateError): void {
    if (this.state.status === 'dismissed') return;
    if (this.state.status !== 'error' || this.state.error !== error) {
      this.set({ status: 'error', error, percent: undefined });
    }
  }

  private set(patch: Partial<Omit<InstallUpdateState, 'revision'>>): void {
    this.state = { ...this.state, ...patch, revision: this.state.revision + 1 };
    this.options.onState?.({ ...this.state });
  }
}

export function createInstalledUpdateService(options: InstalledUpdateOptions): InstalledUpdateService {
  return new InstalledUpdateService(options);
}
