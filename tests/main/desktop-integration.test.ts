import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type * as FileSystem from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DESKTOP_FILE_NAME, DESKTOP_ICON_NAME, DESKTOP_MARKER, DesktopIntegrationError, desktopDataHome,
  desktopEntryContents, desktopExecutable, escapeDesktopExecArgument, installLinuxDesktopIntegration,
  pngSize, removeLinuxDesktopIntegration,
} from '@/main/desktop-integration';

// Fail only the atomic commit of the entry, even on systems where chmod cannot make a directory unwritable.
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof FileSystem>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

const folders: string[] = [];

function folder(): string {
  const created = mkdtempSync(join(tmpdir(), 'acelearn-desktop-'));
  folders.push(created);
  return created;
}

afterEach(() => {
  vi.mocked(renameSync).mockReset();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function png(width = 512): Buffer {
  const content = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(content, 0);
  content.writeUInt32BE(width, 16);
  content.writeUInt32BE(width, 20);
  return content;
}

/** 私有 HOME/XDG：测试绝不碰真实桌面配置。 */
function environment(root: string): { env: NodeJS.ProcessEnv; home: string; xdg: string } {
  const home = join(root, 'home');
  const xdg = join(root, 'xdg');
  mkdirSync(home, { recursive: true });
  return { env: { HOME: home, XDG_DATA_HOME: xdg }, home, xdg };
}

describe('desktop integration paths', () => {
  it('uses an absolute XDG_DATA_HOME, falls back to HOME/.local/share, and refuses neither', () => {
    const root = folder();
    const { env, home, xdg } = environment(root);
    expect(desktopDataHome(env)).toBe(xdg);
    expect(desktopDataHome({ HOME: home, XDG_DATA_HOME: 'relative/path' })).toBe(join(home, '.local', 'share'));
    expect(desktopDataHome({})).toBeNull();
  });

  it('prefers the stable AppImage path, then the packaged executable, and never a dev binary', () => {
    expect(desktopExecutable({ APPIMAGE: '/home/u/Apps/AceLearn.AppImage' }, '/tmp/.mount/acelearn', true))
      .toBe('/home/u/Apps/AceLearn.AppImage');
    expect(desktopExecutable({}, '/opt/AceLearn/acelearn', true)).toBe('/opt/AceLearn/acelearn');
    expect(desktopExecutable({ APPIMAGE: 'relative.AppImage' }, '/opt/AceLearn/acelearn', true))
      .toBe('/opt/AceLearn/acelearn');
    expect(desktopExecutable({}, '/usr/bin/electron', false)).toBeNull();
  });

  it('quotes Exec arguments and escapes path special characters', () => {
    expect(escapeDesktopExecArgument('/home/u/Apps/AceLearn 100%.AppImage'))
      .toBe('/home/u/Apps/AceLearn 100%%.AppImage');
    expect(escapeDesktopExecArgument('a$b`c"d\\e')).toBe('a\\\\$b\\\\`c\\\\"d\\\\\\\\e');
    expect(() => escapeDesktopExecArgument('bad\npath')).toThrow(DesktopIntegrationError);
  });

  it('writes a candidate MIME entry and a unique icon, and does not touch defaults', () => {
    const root = folder();
    const { env, xdg } = environment(root);
    const icon = join(root, 'icon.png');
    writeFileSync(icon, png(512));
    const calls: string[] = [];
    const result = installLinuxDesktopIntegration({
      env,
      executable: '/home/u/Apps/AceLearn 100%.AppImage',
      iconSource: icon,
      refresh: applicationsDir => calls.push(applicationsDir),
    });

    expect(result.desktopFile).toBe(join(xdg, 'applications', DESKTOP_FILE_NAME));
    expect(result.iconFile).toBe(join(xdg, 'icons', 'hicolor', '512x512', 'apps', `${DESKTOP_ICON_NAME}.png`));
    const entry = readFileSync(result.desktopFile, 'utf8');
    expect(entry).toContain('Exec="/home/u/Apps/AceLearn 100%%.AppImage" %U');
    expect(entry).toContain(`Icon=${DESKTOP_ICON_NAME}`);
    expect(entry).toContain('MimeType=application/pdf;application/vnd.openxmlformats-officedocument.presentationml.presentation;');
    expect(entry).toContain('text/markdown;text/x-markdown;');
    expect(entry).toContain(DESKTOP_MARKER);
    expect(existsSync(result.iconFile as string)).toBe(true);
    expect(calls).toEqual([join(xdg, 'applications')]);
  });

  it('validates the complete command before writing the icon', () => {
    const root = folder();
    const { env, xdg } = environment(root);
    const iconSource = join(root, 'icon.png');
    writeFileSync(iconSource, png());
    const executable = desktopExecutable({ APPIMAGE: '/opt/AceLearn.AppImage\n' }, '/tmp/mounted', true);
    expect(() => installLinuxDesktopIntegration({ env, executable, iconSource, refresh: () => {} })).toThrow(DesktopIntegrationError);
    expect(() => installLinuxDesktopIntegration({
      env, executable: '/opt/AceLearn', dataDir: '/tmp/bad\nprofile', iconSource, refresh: () => {},
    })).toThrow(DesktopIntegrationError);
    expect(existsSync(join(xdg, 'icons'))).toBe(false);
    expect(existsSync(join(xdg, 'applications', DESKTOP_FILE_NAME))).toBe(false);
  });

  it.each(['new', 'owned', 'replaced externally', 'identical third-party'])('rolls back only this install’s changes for a %s icon when publishing fails', kind => {
    const root = folder();
    const { env, xdg } = environment(root);
    const iconSource = join(root, 'icon.png');
    const desktop = join(xdg, 'applications', DESKTOP_FILE_NAME);
    const target = join(xdg, 'icons', 'hicolor', '512x512', 'apps', `${DESKTOP_ICON_NAME}.png`);
    const options = { env, executable: '/opt/AceLearn', iconSource, refresh: () => {} };
    const original = png();
    if (kind === 'owned') {
      writeFileSync(iconSource, original);
      installLinuxDesktopIntegration(options);
    }
    const previous = kind === 'owned' ? readFileSync(desktop) : null;
    const next = Buffer.concat([original, Buffer.from('new icon')]);
    writeFileSync(iconSource, next);
    if (kind === 'identical third-party') {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, next);
    }
    const rename = vi.mocked(renameSync).getMockImplementation()!;
    vi.mocked(renameSync).mockImplementation((source, destination) => {
      if (destination !== desktop) return rename(source, destination);
      if (kind === 'replaced externally') writeFileSync(target, 'user replacement');
      throw new Error('entry commit failed');
    });
    expect(() => installLinuxDesktopIntegration(options)).toThrow('entry commit failed');
    if (previous) expect(readFileSync(desktop)).toEqual(previous);
    else expect(existsSync(desktop)).toBe(false);
    if (kind === 'new') expect(existsSync(target)).toBe(false);
    if (kind === 'owned') {
      expect(readFileSync(target)).toEqual(original);
      expect(removeLinuxDesktopIntegration(options)).toBe(true);
      expect(existsSync(target)).toBe(false);
    }
    if (kind === 'replaced externally') expect(readFileSync(target, 'utf8')).toBe('user replacement');
    if (kind === 'identical third-party') expect(readFileSync(target)).toEqual(next);
  });

  it('refuses to overwrite a third-party desktop file and leaves it byte-for-byte intact', () => {
    const root = folder();
    const { env, xdg } = environment(root);
    const applications = join(xdg, 'applications');
    mkdirSync(applications, { recursive: true });
    const desktop = join(applications, DESKTOP_FILE_NAME);
    writeFileSync(desktop, '[Desktop Entry]\nName=Someone else\n');

    expect(() => installLinuxDesktopIntegration({
      env,
      executable: '/opt/AceLearn/acelearn',
      refresh: () => {},
    })).toThrowError(DesktopIntegrationError);
    expect(readFileSync(desktop, 'utf8')).toBe('[Desktop Entry]\nName=Someone else\n');
    expect(removeLinuxDesktopIntegration({ env, refresh: () => {} })).toBe(false);
    expect(existsSync(desktop)).toBe(true);
  });

  it('refuses to overwrite a third-party icon at the same path', () => {
    const root = folder();
    const { env, xdg } = environment(root);
    const icon = join(root, 'icon.png');
    writeFileSync(icon, png(512));
    const target = join(xdg, 'icons', 'hicolor', '512x512', 'apps', `${DESKTOP_ICON_NAME}.png`);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, png(256));

    expect(() => installLinuxDesktopIntegration({
      env, executable: '/opt/AceLearn/acelearn', iconSource: icon, refresh: () => {},
    })).toThrowError(DesktopIntegrationError);
    expect(readFileSync(target)).toEqual(png(256));
    expect(existsSync(join(xdg, 'applications', DESKTOP_FILE_NAME))).toBe(false);
  });

  it('removes only its own desktop file and icon', () => {
    const root = folder();
    const { env } = environment(root);
    const icon = join(root, 'icon.png');
    writeFileSync(icon, png(512));
    const installed = installLinuxDesktopIntegration({
      env, executable: '/opt/AceLearn/acelearn', iconSource: icon, refresh: () => {},
    });

    expect(removeLinuxDesktopIntegration({ env, refresh: () => {} })).toBe(true);
    expect(existsSync(installed.desktopFile)).toBe(false);
    expect(existsSync(installed.iconFile as string)).toBe(false);
    expect(removeLinuxDesktopIntegration({ env, refresh: () => {} })).toBe(false);
  });

  it('preserves a changed installed icon and other sizes when removing integration', () => {
    const root = folder();
    const { env, xdg } = environment(root);
    const icon = join(root, 'icon.png');
    writeFileSync(icon, png(512));
    const installed = installLinuxDesktopIntegration({ env, executable: '/opt/AceLearn/acelearn', iconSource: icon, refresh: () => {} });
    const other = join(xdg, 'icons', 'hicolor', '128x128', 'apps', `${DESKTOP_ICON_NAME}.png`);
    mkdirSync(dirname(other), { recursive: true });
    writeFileSync(other, 'third-party size');
    writeFileSync(installed.iconFile as string, 'user replacement');
    expect(removeLinuxDesktopIntegration({ env, refresh: () => {} })).toBe(true);
    expect(readFileSync(installed.iconFile as string, 'utf8')).toBe('user replacement');
    expect(readFileSync(other, 'utf8')).toBe('third-party size');
  });

  it('updates an owned icon but does not claim an identical icon that already existed', () => {
    const root = folder();
    const { env, xdg } = environment(root);
    const icon = join(root, 'icon.png');
    writeFileSync(icon, png(512));
    const installed = installLinuxDesktopIntegration({ env, executable: '/opt/AceLearn/acelearn', iconSource: icon, refresh: () => {} });
    const updated = png(512);
    updated[23] = 1;
    writeFileSync(icon, updated);
    installLinuxDesktopIntegration({ env, executable: '/opt/AceLearn/new', iconSource: icon, refresh: () => {} });
    expect(readFileSync(installed.iconFile as string)).toEqual(updated);
    removeLinuxDesktopIntegration({ env, refresh: () => {} });
    expect(existsSync(installed.iconFile as string)).toBe(false);
    const shared = join(xdg, 'icons', 'hicolor', '512x512', 'apps', `${DESKTOP_ICON_NAME}.png`);
    writeFileSync(shared, updated);
    installLinuxDesktopIntegration({ env, executable: '/opt/AceLearn/new', iconSource: icon, refresh: () => {} });
    removeLinuxDesktopIntegration({ env, refresh: () => {} });
    expect(readFileSync(shared)).toEqual(updated);
  });

  it('keeps the selected data directory in the file-manager launch command', () => {
    const root = folder();
    const { env } = environment(root);
    const installed = installLinuxDesktopIntegration({
      env, executable: '/opt/AceLearn/acelearn', dataDir: '/home/user/课程 100%', refresh: () => {},
    });
    expect(readFileSync(installed.desktopFile, 'utf8'))
      .toContain('Exec="/opt/AceLearn/acelearn" --data-dir "/home/user/课程 100%%" %U');
  });

  it('reads PNG dimensions without an image library', () => {
    expect(pngSize(png(1024))).toEqual({ width: 1024, height: 1024 });
    expect(pngSize(Buffer.from('not a png'))).toBeNull();
  });

  it('exposes the entry contents without default-program instructions', () => {
    const entry = desktopEntryContents('/opt/AceLearn/acelearn');
    expect(entry.startsWith('[Desktop Entry]\n')).toBe(true);
    expect(entry).toContain('Exec="/opt/AceLearn/acelearn" %U');
    expect(entry).not.toContain('xdg-mime');
  });
});
