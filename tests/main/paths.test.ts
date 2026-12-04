import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { programDir, resolveDataDir, type DataDirInput } from '@/main/paths';

const base: DataDirInput = {
  argv: ['/opt/AceLearn/acelearn'],
  env: {},
  execPath: '/opt/AceLearn/acelearn',
  platform: 'linux',
  isPackaged: true,
  defaultDir: '/home/u/.config/AceLearn',
  isDirectory: () => false,
  hasDatabase: () => false,
};

describe('resolveDataDir', () => {
  it('uses the platform user-data directory by default', () => {
    expect(resolveDataDir(base)).toEqual({ dataDir: base.defaultDir, portable: false });
  });

  it('reuses the DeckRush profile when only it contains a database, even if the new folder exists', () => {
    const legacyDir = join(dirname(base.defaultDir), 'DeckRush');
    const input = { ...base, isDirectory: (dir: string) => dir === base.defaultDir, hasDatabase: (dir: string) => dir === legacyDir };
    expect(resolveDataDir(input)).toEqual({ dataDir: legacyDir, portable: false });
  });

  it('keeps the AceLearn profile when both directories have databases', () => {
    expect(resolveDataDir({ ...base, hasDatabase: () => true })).toEqual({ dataDir: base.defaultDir, portable: false });
  });

  it('switches to portable mode when a data folder sits next to the program', () => {
    // Paths are built with the host's node:path, as in the packaged app.
    const portableDir = join('/opt/AceLearn', 'data');
    const choice = resolveDataDir({ ...base, isDirectory: path => path === portableDir, hasDatabase: () => true });
    expect(choice).toEqual({ dataDir: portableDir, portable: true });
  });

  it('ignores a data folder next to the Electron binary in development', () => {
    expect(resolveDataDir({ ...base, isPackaged: false, isDirectory: () => true }).portable).toBe(false);
  });

  it('prefers --data-dir over the environment and portable mode', () => {
    const input = { ...base, env: { DECKRUSH_DATA_DIR: '/env/dir' }, isDirectory: () => true };
    expect(resolveDataDir({ ...input, argv: ['x', '--data-dir', '/flag/dir'] }).dataDir).toBe(resolve('/flag/dir'));
    expect(resolveDataDir({ ...input, argv: ['x', '--data-dir=/flag/eq'] }).dataDir).toBe(resolve('/flag/eq'));
    expect(resolveDataDir(input).dataDir).toBe(resolve('/env/dir'));
  });
});

describe('programDir', () => {
  it('reports the folder of the portable exe, not its temp unpack dir', () => {
    expect(programDir({ PORTABLE_EXECUTABLE_DIR: 'D:\\Tools' }, 'C:\\Temp\\x\\AceLearn.exe', 'win32')).toBe('D:\\Tools');
  });

  it('reports the folder holding the AppImage', () => {
    expect(programDir({ APPIMAGE: '/home/u/Apps/AceLearn.AppImage' }, '/tmp/.mount_x/acelearn', 'linux')).toBe('/home/u/Apps');
  });

  it('reports the folder holding AceLearn.app on macOS', () => {
    expect(programDir({}, '/Users/u/Desktop/AceLearn.app/Contents/MacOS/AceLearn', 'darwin')).toBe('/Users/u/Desktop');
  });
});
