/**
 * Linux 用户级桌面集成：显式安装 / 移除一份 desktop entry 与图标，让文件管理器的「打开方式」出现 AceLearn。
 *
 * - 只写 `$XDG_DATA_HOME`（或 `~/.local/share`）；不 sudo、不写系统目录。
 * - 只写 `OpenWith` 候选：不调用 `xdg-mime default`，也不修改任何扩展名的默认程序。
 * - desktop 文件名与图标名都带应用 id；目标已存在且不是我们写的（没有标记）时拒绝覆盖。
 * - 卸载只删除带标记的 desktop 文件与安装收据中校验一致的图标，第三方或后来修改的文件原样保留。
 * - 测试用私有 HOME/XDG_DATA_HOME，并注入空 refresh，避免真实注册。
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, basename, dirname, join } from 'node:path';

export const DESKTOP_FILE_NAME = 'io.github.edunovateam.deckrush.desktop';
export const DESKTOP_ICON_NAME = 'io.github.edunovateam.deckrush';
export const DESKTOP_MARKER = 'X-AceLearn-Desktop-Integration=1';

export const DESKTOP_MIME_TYPES: readonly string[] = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/markdown',
  'text/x-markdown',
];

export type DesktopRefresh = (applicationsDir: string, env: NodeJS.ProcessEnv) => void;

export interface DesktopIntegrationOptions {
  env: NodeJS.ProcessEnv;
  /** 稳定启动命令：AppImage 用 APPIMAGE，安装版用可执行文件。null = 当前构建不提供集成。 */
  executable: string | null;
  dataDir?: string;
  iconSource?: string;
  refresh?: DesktopRefresh;
}

export interface DesktopInstallResult {
  desktopFile: string;
  iconFile: string | null;
}

export type DesktopIntegrationErrorCode = 'no-data-home' | 'no-executable' | 'occupied';

export class DesktopIntegrationError extends Error {
  constructor(readonly code: DesktopIntegrationErrorCode, message: string) {
    super(message);
  }
}

function absoluteOrNull(value: string | undefined): string | null {
  return value && isAbsolute(value) ? value : null;
}

/** `$XDG_DATA_HOME`（必须是绝对路径）或 `$HOME/.local/share`；都没有时为 null。 */
export function desktopDataHome(env: NodeJS.ProcessEnv): string | null {
  const xdg = absoluteOrNull(env['XDG_DATA_HOME']);
  if (xdg) return xdg;
  const home = absoluteOrNull(env['HOME']);
  return home ? join(home, '.local', 'share') : null;
}

export function desktopApplicationsDir(env: NodeJS.ProcessEnv): string | null {
  const dataHome = desktopDataHome(env);
  return dataHome ? join(dataHome, 'applications') : null;
}

/** AppImage 里 `process.execPath` 是临时挂载路径，必须用 `APPIMAGE` 指向的文件。 */
export function desktopExecutable(env: NodeJS.ProcessEnv, execPath: string, isPackaged: boolean): string | null {
  const appImage = absoluteOrNull(env['APPIMAGE']);
  if (appImage) return appImage;
  if (!isPackaged) return null;
  return absoluteOrNull(execPath);
}

/** Exec 字段中的参数：加双引号，转义 `\`、`` ` ``、`$`、`"`，字面 `%` 写成 `%%`。换行/NUL 拒绝。 */
export function escapeDesktopExecArgument(value: string): string {
  if (value.includes('\0') || value.includes('\r') || value.includes('\n')) {
    throw new DesktopIntegrationError('no-executable', 'Unsupported character in executable path');
  }
  const quoted = value.replace(/%/g, '%%').replace(/[\\`$"]/g, match => `\\${match}`);
  // Desktop Entry string escaping is decoded before the Exec quoting rules.
  return quoted.replace(/\\/g, '\\\\');
}

export function desktopEntryContents(executable: string, iconName = DESKTOP_ICON_NAME, dataDir?: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=AceLearn',
    'Comment=Courseware speed reader / 课件速读',
    `Exec="${escapeDesktopExecArgument(executable)}"${dataDir ? ` --data-dir "${escapeDesktopExecArgument(dataDir)}"` : ''} %U`,
    `Icon=${iconName}`,
    'Terminal=false',
    'StartupNotify=true',
    `StartupWMClass=${DESKTOP_ICON_NAME}`,
    'Categories=Education;Office;',
    `MimeType=${DESKTOP_MIME_TYPES.map(type => `${type};`).join('')}`,
    DESKTOP_MARKER,
    '',
  ].join('\n');
}

const ICON_DIRECTORIES = [1024, 512, 256, 128, 96, 64, 48, 32, 24, 16];

/** PNG 的 IHDR 宽高（不依赖图像库）；不是 PNG 或数据太短时返回 null。 */
export function pngSize(content: Uint8Array): { width: number; height: number } | null {
  if (content.length < 24) return null;
  if (content[0] !== 0x89 || content[1] !== 0x50 || content[2] !== 0x4e || content[3] !== 0x47) return null;
  const view = new DataView(content.buffer, content.byteOffset, content.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function iconFilePath(dataHome: string, width: number): string {
  const size = ICON_DIRECTORIES.find(candidate => width >= candidate) ?? ICON_DIRECTORIES[ICON_DIRECTORIES.length - 1];
  return join(dataHome, 'icons', 'hicolor', `${size}x${size}`, 'apps', `${DESKTOP_ICON_NAME}.png`);
}

function ownedFile(path: string): boolean {
  try { return readFileSync(path, 'utf8').split(/\r?\n/).includes(DESKTOP_MARKER); } catch { return false; }
}

function iconReceipt(dataHome: string, entry: string): { path: string; digest: string } | null {
  const size = Number(entry.match(/^X-AceLearn-Icon-Size=(\d+)$/m)?.[1]);
  const digest = entry.match(/^X-AceLearn-Icon-SHA256=([a-f0-9]{64})$/m)?.[1];
  return ICON_DIRECTORIES.includes(size) && digest ? { path: iconFilePath(dataHome, size), digest } : null;
}

function matchesReceipt(receipt: { path: string; digest: string } | null, content?: Uint8Array): boolean {
  if (!receipt) return false;
  try { return createHash('sha256').update(content ?? readFileSync(receipt.path)).digest('hex') === receipt.digest; } catch { return false; }
}

function sameContent(path: string, content: Uint8Array): boolean {
  try {
    const existing = readFileSync(path);
    return existing.length === content.length && existing.equals(content);
  } catch {
    return false;
  }
}

function writeAtomic(path: string, content: string | Uint8Array): void {
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(temporary, content, { mode: 0o644 });
    renameSync(temporary, path);
  } catch (cause) {
    rmSync(temporary, { force: true });
    throw cause;
  }
}

function defaultRefresh(applicationsDir: string, env: NodeJS.ProcessEnv): void {
  try {
    execFile('update-desktop-database', [applicationsDir], { env }, () => { /* optional helper */ });
  } catch { /* missing helper is not an install failure */ }
}

export function installLinuxDesktopIntegration(options: DesktopIntegrationOptions): DesktopInstallResult {
  const env = options.env;
  const dataHome = desktopDataHome(env);
  if (!dataHome) throw new DesktopIntegrationError('no-data-home', 'No writable user data directory');
  if (!options.executable) throw new DesktopIntegrationError('no-executable', 'No stable executable');
  const applicationsDir = join(dataHome, 'applications');
  const desktopFile = join(applicationsDir, DESKTOP_FILE_NAME);

  if (existsSync(desktopFile) && !ownedFile(desktopFile)) {
    throw new DesktopIntegrationError('occupied', `Refusing to overwrite ${desktopFile}`);
  }

  let entry = desktopEntryContents(options.executable, DESKTOP_ICON_NAME, options.dataDir);
  let iconContent: Buffer | null = null;
  if (options.iconSource) {
    try { iconContent = readFileSync(options.iconSource); } catch { /* The bundled icon is optional. */ }
  }
  const iconFile = iconContent ? iconFilePath(dataHome, pngSize(iconContent)?.width ?? 512) : null;
  let previousIcon: Buffer | null = null;
  let changeIcon = false;
  if (iconFile && iconContent) {
    const receipt = existsSync(desktopFile) ? iconReceipt(dataHome, readFileSync(desktopFile, 'utf8')) : null;
    previousIcon = existsSync(iconFile) ? readFileSync(iconFile) : null;
    changeIcon = !previousIcon?.equals(iconContent);
    if (!previousIcon || (receipt?.path === iconFile && matchesReceipt(receipt, previousIcon))) {
      const size = basename(dirname(dirname(iconFile))).split('x')[0];
      entry += `X-AceLearn-Icon-Size=${size}\nX-AceLearn-Icon-SHA256=${createHash('sha256').update(iconContent).digest('hex')}\n`;
    } else if (changeIcon) {
      throw new DesktopIntegrationError('occupied', `Refusing to overwrite ${iconFile}`);
    }
  }

  mkdirSync(applicationsDir, { recursive: true, mode: 0o755 });
  if (changeIcon && iconFile && iconContent) {
    mkdirSync(dirname(iconFile), { recursive: true, mode: 0o755 });
    writeAtomic(iconFile, iconContent);
  }
  try {
    writeAtomic(desktopFile, entry);
  } catch (cause) {
    // The desktop entry is the ownership receipt. Undo only our write, never a subsequent replacement.
    if (changeIcon && iconFile && iconContent && sameContent(iconFile, iconContent)) {
      if (previousIcon) writeAtomic(iconFile, previousIcon);
      else rmSync(iconFile, { force: true });
    }
    throw cause;
  }
  (options.refresh ?? defaultRefresh)(applicationsDir, env);
  return { desktopFile, iconFile };
}

export function removeLinuxDesktopIntegration(
  options: Pick<DesktopIntegrationOptions, 'env' | 'refresh'>,
): boolean {
  const env = options.env;
  const dataHome = desktopDataHome(env);
  if (!dataHome) return false;
  const applicationsDir = join(dataHome, 'applications');
  const desktopFile = join(applicationsDir, DESKTOP_FILE_NAME);
  if (!existsSync(desktopFile) || !ownedFile(desktopFile)) return false;
  const receipt = iconReceipt(dataHome, readFileSync(desktopFile, 'utf8'));
  rmSync(desktopFile, { force: true });
  if (receipt && matchesReceipt(receipt)) rmSync(receipt.path, { force: true });

  (options.refresh ?? defaultRefresh)(applicationsDir, env);
  return true;
}
