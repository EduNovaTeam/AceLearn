/**
 * 启动时检查新版本（只提示，不下载）：向 GitHub 查询最新的正式 Release（`releases/latest` 不含预发布与草稿），
 * 版本号高于当前版本时把版本号与 Release 页面地址交给页面，由新建对话页右上角提示。请求不带任何用户数据；
 * 失败、超时或标签不是 vX.Y.Z 时视为没有新版本，不打扰用户。每次启动只查一次（主进程缓存结果）。
 */
export const UPDATE_CHANNEL = 'deckrush:update-check';
const RELEASES_PAGE = 'https://github.com/EduNovaTeam/AceLearn/releases';
const LATEST_RELEASE_API = 'https://api.github.com/repos/EduNovaTeam/AceLearn/releases/latest';
const TIMEOUT_MS = 10_000;

export interface AvailableUpdate {
  version: string;
  url: string;
  /** Windows 安装版由应用内更新接管时，页面不再显示 Release 页面提示。 */
  installable?: true;
}
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** `1.2.3` / `v1.2.3` → [1, 2, 3]；带预发布后缀或其他格式 → null。 */
export function parseVersion(value: unknown): [number, number, number] | null {
  const match = typeof value === 'string' ? /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value.trim()) : null;
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function isNewer(candidate: [number, number, number], current: [number, number, number]): boolean {
  for (let index = 0; index < 3; index += 1) {
    if (candidate[index] !== current[index]) return candidate[index] > current[index];
  }
  return false;
}

/** 查询最新 Release；有更高的正式版本时返回它，否则（含任何失败）返回 null。 */
export async function checkForUpdate(fetch: Fetch, currentVersion: string): Promise<AvailableUpdate | null> {
  const current = parseVersion(currentVersion);
  if (!current) return null;
  try {
    const response = await fetch(LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `AceLearn/${currentVersion}` },
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    const tag = body && typeof body === 'object' && 'tag_name' in body ? body.tag_name : null;
    const latest = parseVersion(tag);
    if (!latest || !isNewer(latest, current)) return null;
    // 页面地址按版本号自行拼出，不采用响应里的链接。
    const version = latest.join('.');
    return { version, url: `${RELEASES_PAGE}/tag/v${version}` };
  } catch {
    return null;
  }
}
