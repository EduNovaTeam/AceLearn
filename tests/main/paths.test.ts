import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { programDir, resolveDataDir, type DataDirInput } from '@/main/paths';

const base: DataDirInput = {
  argv: ['/opt/DeckRush/deckrush'],
  env: {},
  execPath: '/opt/DeckRush/deckrush',
  platform: 'linux',
  isPackaged: true,
  defaultDir: '/home/u/.config/DeckRush',
  isDirectory: () => false,
};

describe('resolveDataDir', () => {
  it('uses the platform user-data directory by default', () => {
    expect(resolveDataDir(base)).toEqual({ dataDir: '/home/u/.config/DeckRush', portable: false });
  });

  it('switches to portable mode when a data folder sits next to the program', () => {
    // Paths are built with the host's node:path, as in the packaged app.
    const portableDir = join('/opt/DeckRush', 'data');
    const choice = resolveDataDir({ ...base, isDirectory: path => path === portableDir });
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
    expect(programDir({ PORTABLE_EXECUTABLE_DIR: 'D:\\Tools' }, 'C:\\Temp\\x\\DeckRush.exe', 'win32')).toBe('D:\\Tools');
  });

  it('reports the folder holding the AppImage', () => {
    expect(programDir({ APPIMAGE: '/home/u/Apps/DeckRush.AppImage' }, '/tmp/.mount_x/deckrush', 'linux')).toBe('/home/u/Apps');
  });

  it('reports the folder holding DeckRush.app on macOS', () => {
    expect(programDir({}, '/Users/u/Desktop/DeckRush.app/Contents/MacOS/DeckRush', 'darwin')).toBe('/Users/u/Desktop');
  });
});
