// @vitest-environment node
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import type * as ChildProcess from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createInstalledUpdateService, InstalledNsisUpdater, isInstalledUpdateSupported,
  NSIS_MARKER, type InstalledUpdateOptions,
} from '@/main/installed-update';
import type { InstallUpdateState } from '@/main/update-protocol';

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof ChildProcess>(), spawn: vi.fn(),
}));
afterEach(() => { vi.useRealTimers(); vi.mocked(spawn).mockReset(); vi.unstubAllEnvs(); });

const root = join(tmpdir(), 'acelearn-updater-test');
const resourcesPath = join(root, 'resources');
const execPath = join(root, 'AceLearn.exe');
const dataDir = join(root, 'profile');
const handoffDir = join(root, '用户 profile & notes');
const updateArgs = ['--updated', `--acelearn-update-data-dir=${handoffDir}`, '--acelearn-update-language=2052', `/D=${root}`];

class FakeUpdater extends EventEmitter {
  netSession = { webRequest: { onBeforeSendHeaders: vi.fn() } };
  autoDownload = true;
  autoInstallOnAppQuit = true;
  autoRunAppAfterInstall = true;
  allowPrerelease = true;
  allowDowngrade = true;
  disableDifferentialDownload = false;
  disableWebInstaller = false;
  installDirectory?: string;
  checkForUpdates = vi.fn(async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.2.0' } }));
  downloadUpdate = vi.fn(async (): Promise<unknown> => []);
  quitAndInstall = vi.fn(async () => {});
}

function create(overrides: Partial<InstalledUpdateOptions> = {}) {
  const updater = new FakeUpdater();
  const states: InstallUpdateState[] = [];
  const env: NodeJS.ProcessEnv = {};
  const service = createInstalledUpdateService({
    platform: 'win32', isPackaged: true, resourcesPath, execPath, dataDir,
    language: () => 'zh', env, markerExists: () => true, updater,
    onState: state => states.push(state), ...overrides,
  });
  return { service, updater, states, env };
}

async function available(overrides: Partial<InstalledUpdateOptions> = {}) {
  const setup = create(overrides);
  await setup.service.check();
  return setup;
}

describe('installed update gate', () => {
  it('requires a packaged Windows NSIS marker and rejects either portable indicator', () => {
    const markerExists = vi.fn((path: string) => path === join(resourcesPath, NSIS_MARKER));
    const base = { platform: 'win32' as const, isPackaged: true, resourcesPath, env: {}, markerExists };
    expect(isInstalledUpdateSupported(base)).toBe(true);
    for (const platform of ['linux', 'darwin'] as const) expect(isInstalledUpdateSupported({ ...base, platform })).toBe(false);
    expect(isInstalledUpdateSupported({ ...base, isPackaged: false })).toBe(false);
    expect(isInstalledUpdateSupported({ ...base, env: { PORTABLE_EXECUTABLE_DIR: root } })).toBe(false);
    expect(isInstalledUpdateSupported({ ...base, env: { PORTABLE_EXECUTABLE_FILE: execPath } })).toBe(false);
    expect(isInstalledUpdateSupported({ ...base, markerExists: () => false })).toBe(false);
  });

  it('does not construct an Electron updater or expose installation actions on unsupported builds', async () => {
    // No fake updater: construction would fail outside Electron if the platform gate ran too late.
    const { service } = create({ platform: 'linux', updater: undefined });
    expect(service.getState()).toBeNull();
    expect(await service.check()).toBeNull();
    await service.download();
    await service.install();
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('installed update lifecycle', () => {
  it('shares one startup check with the old notice and never downloads without consent', async () => {
    const { service, updater, states } = create();
    const first = service.check();
    expect(service.check()).toBe(first);
    expect(await first).toEqual({
      version: '0.2.0', url: 'https://github.com/EduNovaTeam/AceLearn/releases/tag/v0.2.0', installable: true,
    });
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(states.map(state => state.status)).toEqual(['checking', 'available']);
    expect(states.map(state => state.revision)).toEqual([1, 2]);
  });

  it('removes rollout identifiers before the first metadata request and on redirects without losing other headers', async () => {
    const { service, updater } = create();
    const sent: Electron.BeforeSendResponse['requestHeaders'][] = [];
    function request(requestHeaders: Record<string, string>) {
      const intercept = updater.netSession.webRequest.onBeforeSendHeaders.mock.calls.at(-1)?.[0];
      if (!intercept) sent.push(requestHeaders);
      else intercept({ requestHeaders }, (result: Electron.BeforeSendResponse) => sent.push(result.requestHeaders ?? requestHeaders));
    }
    updater.checkForUpdates.mockImplementationOnce(async () => {
      request({ Accept: 'application/atom+xml', 'x-user-staging-id': 'persistent' });
      request({ 'X-User-Staging-ID': 'persistent', 'X-User-Staging-ID-Extra': 'keep' });
      request({ Accept: 'application/octet-stream' });
      return { isUpdateAvailable: false, updateInfo: { version: '0.1.5' } };
    });
    expect(await service.check()).toBeNull();
    expect(sent).toEqual([
      { Accept: 'application/atom+xml' }, { 'X-User-Staging-ID-Extra': 'keep' }, { Accept: 'application/octet-stream' },
    ]);
  });

  it('skips the network lookup when the updater session cannot remove tracking headers', async () => {
    const { service, updater } = create();
    updater.netSession.webRequest.onBeforeSendHeaders.mockImplementationOnce(() => { throw new Error('session unavailable'); });
    expect(await service.check()).toBeNull();
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(service.getState()?.status).toBe('idle');
  });

  it.each(['offer', 'checkpoint failed', 'download failed', 'install failed'])('defers %s until a fresh process and rejects stale actions', async stage => {
    const { service, updater, states } = await available();
    if (stage === 'download failed') {
      updater.downloadUpdate.mockRejectedValueOnce(new Error('offline'));
      await expect(service.download()).rejects.toThrow('Update download failed.');
    } else if (stage !== 'offer') {
      await service.download();
      if (stage === 'install failed') {
        updater.quitAndInstall.mockRejectedValueOnce(new Error('installer unavailable'));
        await expect(service.install()).rejects.toThrow('Update installation failed.');
      }
    }
    const previous = service.getState()!;
    service.dismiss();
    expect(service.getState()).toMatchObject({ status: 'dismissed', revision: previous.revision + 1 });
    expect(states.at(-1)).toEqual(service.getState());
    expect(await service.check()).toBeNull();
    await expect(service.download()).rejects.toThrow('Update dismissed.');
    await expect(service.install()).rejects.toThrow('Update dismissed.');
    expect(service.getState()).toMatchObject({ status: 'dismissed', revision: previous.revision + 1 });
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(stage === 'offer' ? 0 : 1);
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(stage === 'install failed' ? 1 : 0);
    expect((await available()).service.getState()?.status).toBe('available');
  });

  it('keeps failed/no-update checks quiet and does not retry a failed check in this process', async () => {
    const quiet = create();
    quiet.updater.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { version: '0.1.5' } });
    expect(await quiet.service.check()).toBeNull();
    expect(quiet.service.getState()?.status).toBe('idle');
    const failing = create();
    failing.updater.checkForUpdates.mockRejectedValueOnce(new Error('offline'));
    expect(await failing.service.check()).toBeNull();
    await failing.service.check();
    expect(failing.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(failing.service.getState()?.status).toBe('idle');
  });

  it('deduplicates downloads, reports actual progress and waits for verified download completion', async () => {
    const pending = Promise.withResolvers<unknown>();
    const { service, updater, states } = await available();
    updater.downloadUpdate.mockReturnValueOnce(pending.promise);
    const first = service.download();
    expect(service.download()).toBe(first);
    await Promise.resolve();
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    updater.emit('download-progress', { percent: 37.5 });
    service.dismiss(); // A stale action cannot suspend an in-flight download.
    expect(service.getState()).toMatchObject({ status: 'downloading', percent: 37.5 });
    updater.emit('update-downloaded', { version: '0.2.0', downloadedFile: '/private/installer.exe' });
    await service.install();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    pending.resolve([]);
    await first;
    expect(service.getState()).toMatchObject({ status: 'downloaded', percent: 100 });
    expect(states.every((state, index) => index === 0 || state.revision > states[index - 1].revision)).toBe(true);
    expect(JSON.stringify(states)).not.toContain('/private');
  });

  it('rejects checksum failures, never installs them, and permits a fresh download retry', async () => {
    const { service, updater, states } = await available();
    updater.downloadUpdate.mockImplementationOnce(async () => {
      updater.emit('error', new Error('ERR_CHECKSUM_MISMATCH /private/path'));
      throw new Error('ERR_CHECKSUM_MISMATCH /private/path');
    });
    await expect(service.download()).rejects.toThrow('Update download failed.');
    expect(service.getState()).toMatchObject({ status: 'error', error: 'download' });
    await service.install();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(states.filter(state => state.status === 'error')).toHaveLength(1);
    await service.download();
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(service.getState()?.status).toBe('downloaded');
  });

  it.each([['zh', '2052'], ['en', '1033']] as const)('installs ready downloads visibly with the current %s language and original profile', async (language, code) => {
    let current: 'zh' | 'en' = language === 'zh' ? 'en' : 'zh';
    const { service, updater, env } = await available({ language: () => current });
    await service.install();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await service.download();
    current = language;
    await service.install();
    await service.install();
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, false);
    expect(updater.installDirectory).toBe(dirname(execPath));
    expect(env).toMatchObject({ DECKRUSH_UPDATE_DATA_DIR: dataDir, DECKRUSH_UPDATE_LANGUAGE: code });
    expect(service.getState()?.status).toBe('installing');
  });

  it('deduplicates pending installation, exposes asynchronous failure and retries without downloading again', async () => {
    const pending = Promise.withResolvers<void>();
    const { service, updater } = await available();
    await service.download();
    updater.quitAndInstall.mockReturnValueOnce(pending.promise);
    const installing = service.install();
    await service.install();
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
    pending.reject(new Error('spawn failed /private/path'));
    await expect(installing).rejects.toThrow('Update installation failed.');
    expect(service.getState()).toMatchObject({ status: 'error', error: 'install' });
    await service.install();
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(2);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('propagates synchronous launch failures and synchronous error events', async () => {
    const { service, updater } = await available();
    await service.download();
    updater.quitAndInstall.mockImplementationOnce(() => { throw new Error('spawn'); });
    await expect(service.install()).rejects.toThrow('Update installation failed.');
    updater.quitAndInstall.mockImplementationOnce(async () => { updater.emit('error', new Error('spawn')); });
    await expect(service.install()).rejects.toThrow('Update installation failed.');
    expect(service.getState()).toMatchObject({ status: 'error', error: 'install' });
  });

  it('keeps snapshots isolated and disables automatic, prerelease, downgrade and partial installation modes', async () => {
    const { service, states, updater } = await available();
    const snapshot = states.at(-1)!;
    snapshot.status = 'error';
    expect(service.getState()?.status).toBe('available');
    expect(updater).toMatchObject({
      autoDownload: false, autoInstallOnAppQuit: false, autoRunAppAfterInstall: false,
      allowPrerelease: false, allowDowngrade: false, disableDifferentialDownload: true, disableWebInstaller: true,
    });
  });
});

/** Exercise real BaseUpdater.install with an already-verified cache record; no download or process side effects. */
function launchFixture(admin = false) {
  vi.stubEnv('DECKRUSH_UPDATE_DATA_DIR', handoffDir);
  vi.stubEnv('DECKRUSH_UPDATE_LANGUAGE', '2052');
  const quit = vi.fn();
  const updater = new InstalledNsisUpdater(null, {
    version: '0.1.5', name: 'AceLearn', isPackaged: true, appUpdateConfigPath: join(resourcesPath, 'app-update.yml'),
    userDataPath: dataDir, baseCachePath: root, whenReady: async () => {}, relaunch: vi.fn(), quit, onQuit: vi.fn(),
  });
  updater.logger = null;
  updater.installDirectory = root;
  Object.assign(updater, { downloadedUpdateHelper: { file: join(root, 'setup.exe'), downloadedFileInfo: { isAdminRightsRequired: admin } } });
  const children: (EventEmitter & { unref: ReturnType<typeof vi.fn> })[] = [];
  vi.mocked(spawn).mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    children.push(child);
    return child as unknown as ChildProcess.ChildProcess;
  });
  return { updater, quit, children };
}

describe('NSIS launch acknowledgement', () => {
  it('does not quit on an async spawn failure, retries, and quits only after successful spawn', async () => {
    vi.useFakeTimers();
    const { updater, quit, children } = launchFixture();
    const first = updater.quitAndInstall();
    expect(quit).not.toHaveBeenCalled();
    children[0].emit('error', Object.assign(new Error('missing installer'), { code: 'ENOENT' }));
    await expect(first).rejects.toThrow('missing installer');
    vi.runAllTimers();
    expect(quit).not.toHaveBeenCalled();
    const retry = updater.quitAndInstall();
    expect(spawn).toHaveBeenLastCalledWith(join(root, 'setup.exe'), updateArgs, { detached: true, stdio: 'ignore' });
    children[1].emit('spawn');
    await retry;
    vi.runAllTimers();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(children[1].unref).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('preserves elevation (required=%s) and keeps the app open if elevated spawn fails', async admin => {
    vi.useFakeTimers();
    vi.stubGlobal('process', Object.assign(Object.create(process), { resourcesPath }));
    try {
      const { updater, quit, children } = launchFixture(admin);
      const installing = updater.quitAndInstall();
      if (!admin) {
        children[0].emit('error', Object.assign(new Error('permission denied'), { code: 'EACCES' }));
        await Promise.resolve();
      }
      expect(spawn).toHaveBeenLastCalledWith(join(resourcesPath, 'elevate.exe'), [join(root, 'setup.exe'), ...updateArgs], { detached: true, stdio: 'ignore' });
      children.at(-1)!.emit('error', new Error('elevation helper missing'));
      await expect(installing).rejects.toThrow('elevation helper missing');
      vi.runAllTimers();
      expect(quit).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
