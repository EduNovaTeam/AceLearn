/**
 * Where AceLearn keeps its data.
 *
 * Order: `--data-dir <path>` / `--data-dir=<path>` → `DECKRUSH_DATA_DIR` → portable mode (a `data` folder next to the
 * packaged program) → the platform user-data directory (reuse a DeckRush database in place on upgrade).
 *
 * "Next to the program" is the folder the user sees: the portable .exe on Windows (electron-builder unpacks it to a
 * temp dir and reports the original folder in PORTABLE_EXECUTABLE_DIR), the .AppImage file on Linux, and the folder
 * containing AceLearn.app on macOS (not the binary inside the bundle).
 */
import { dirname, join, resolve } from 'node:path';

export interface DataDirInput {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  execPath: string;
  platform: NodeJS.Platform;
  isPackaged: boolean;
  /** Electron's app.getPath('userData'). */
  defaultDir: string;
  isDirectory: (path: string) => boolean;
  hasDatabase: (dir: string) => boolean;
}

export interface DataDirChoice {
  dataDir: string;
  portable: boolean;
}

function flagValue(argv: readonly string[]): string | null {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith('--data-dir=')) return arg.slice('--data-dir='.length) || null;
    if (arg === '--data-dir') return argv[index + 1] ?? null;
  }
  return null;
}

/** The folder the user put the program in. */
export function programDir(env: DataDirInput['env'], execPath: string, platform: NodeJS.Platform): string {
  if (env.PORTABLE_EXECUTABLE_DIR) return env.PORTABLE_EXECUTABLE_DIR;
  if (env.APPIMAGE) return dirname(env.APPIMAGE);
  if (platform === 'darwin') {
    const bundleEnd = execPath.indexOf('.app/');
    if (bundleEnd >= 0) return dirname(execPath.slice(0, bundleEnd + '.app'.length));
  }
  return dirname(execPath);
}

export function resolveDataDir(input: DataDirInput): DataDirChoice {
  const flag = flagValue(input.argv);
  if (flag) return { dataDir: resolve(flag), portable: false };
  const fromEnv = input.env.DECKRUSH_DATA_DIR?.trim();
  if (fromEnv) return { dataDir: resolve(fromEnv), portable: false };
  if (input.isPackaged) {
    const candidate = join(programDir(input.env, input.execPath, input.platform), 'data');
    if (input.isDirectory(candidate)) return { dataDir: candidate, portable: true };
  }
  const legacyDir = join(dirname(input.defaultDir), 'DeckRush');
  if (!input.hasDatabase(input.defaultDir) && input.hasDatabase(legacyDir)) {
    return { dataDir: legacyDir, portable: false };
  }
  return { dataDir: input.defaultDir, portable: false };
}
