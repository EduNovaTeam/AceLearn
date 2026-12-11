/**
 * 把命令行 / 第二实例 / open-file / File→Open 给到的路径归一化后送进授权队列。
 *
 * 参数隔离：跳过可执行文件本身、Electron/Chromium 开关（含带值的开关）与不支持的后缀；`--` 之后仍按位置参数处理，
 * 因此文件名以 `-` 开头也能打开。相对路径按事件给出的工作目录解析，`file://` URI 先解码再解析（中文、空格、`%`
 * 都交给 URL/路径实现，不做 shell 字符串拼接）。同一路径出现两次会排两次队，每次都是新的打开请求。
 */
import { extname, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NATIVE_OPEN_EXTENSIONS, type NativeOpenDocument, type NativeOpenRegistry } from '@/server/native-open';

export interface DocumentPathOptions {
  cwd?: string;
  platform?: NodeJS.Platform;
}

/** 这些开关后面跟一个值（不是文档），例如 `--data-dir <dir>`、`--inspect 9229`。 */
const VALUE_SWITCHES: Record<string, true> = {
  '--data-dir': true, '--user-data-dir': true, '--inspect': true, '--inspect-brk': true, '--inspect-port': true,
  '--remote-debugging-port': true, '--remote-debugging-address': true, '--log-file': true, '--require': true,
  '--loader': true, '--experimental-loader': true, '--openssl-config': true, '--proxy-server': true,
  '--proxy-bypass-list': true, '--js-flags': true, '--lang': true, '--origin': true, '--window-size': true,
  '--force-device-scale-factor': true,
};

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return value.slice(1, -1);
  }
  return value;
}

export function isSupportedDocumentPath(path: string): boolean {
  return NATIVE_OPEN_EXTENSIONS.includes(extname(path).toLowerCase());
}

/**
 * 单个参数 → 绝对路径（不做磁盘检查；登记队列时会再确认是普通文件）。
 * 只接受普通路径与 file:// URI；http(s) 等远程地址、空串、带 NUL/换行的值返回 null。
 */
export function resolveDocumentPath(value: string, options: DocumentPathOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const cwd = options.cwd ?? process.cwd();
  const windows = platform === 'win32';
  const path = windows ? win32 : posix;
  const raw = unquote(String(value ?? '').trim());
  if (!raw || raw.includes('\0') || /[\r\n]/.test(raw)) return null;

  const windowsDrive = windows && /^[a-zA-Z]:[\\/]/.test(raw);
  const uriLike = !windowsDrive && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw);
  if (uriLike) {
    if (!/^file:/i.test(raw)) return null;
    try {
      return fileURLToPath(new URL(raw), { windows });
    } catch {
      return null;
    }
  }
  return path.resolve(cwd, raw);
}

/**
 * 从一次启动/第二实例的 argv 里取出文档路径（绝对路径、按出现顺序、保留重复）。
 * 第一个参数（可执行文件）总是跳过；`--` 之前的开关与其值不会进入结果。
 */
export function documentArguments(argv: readonly string[], options: DocumentPathOptions = {}): string[] {
  const result: string[] = [];
  let positional = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (index === 0) continue;
    if (!positional) {
      if (argument === '--') { positional = true; continue; }
      if (argument.startsWith('-')) {
        if (!argument.includes('=') && Object.hasOwn(VALUE_SWITCHES, argument)) index += 1;
        continue;
      }
    }
    const path = resolveDocumentPath(argument, options);
    if (path && isSupportedDocumentPath(path)) result.push(path);
  }
  return result;
}

/** 把 argv 里的文档登记进队列；返回这次新增的条目（顺序同 argv）。 */
export function queueDocumentArguments(
  registry: NativeOpenRegistry,
  argv: readonly string[],
  options: DocumentPathOptions = {},
): NativeOpenDocument[] {
  const added: NativeOpenDocument[] = [];
  for (const path of documentArguments(argv, options)) {
    const document = registry.add(path);
    if (document) added.push(document);
  }
  return added;
}
