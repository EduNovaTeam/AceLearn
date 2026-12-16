/**
 * 主进程与 preload 共享的「已安装版本更新」消息名与类型。这里不 import 任何 Node/Electron 运行时模块，
 * 沙箱中的 preload 可以安全打包。状态只含版本号、进度与错误类别；安装器的路径、下载地址与版本都由主进程
 * 决定，页面不能传入，因此快照里也没有 URL 或路径。
 */

/** 主进程 → 页面：更新状态快照（随时可能到达）。 */
export const UPDATE_STATE_CHANNEL = 'deckrush:update-state';
/** invoke：当前快照；不提供安装更新的构建返回 null。 */
export const UPDATE_GET_STATE_CHANNEL = 'deckrush:update-get-state';
/** invoke：本次启动不再提示；仅在提示或失败时使用。 */
export const UPDATE_DISMISS_CHANNEL = 'deckrush:update-dismiss';
/** invoke：用户同意后开始下载；只有处于 available / error(download) 时才有效。 */
export const UPDATE_DOWNLOAD_CHANNEL = 'deckrush:update-download';
/** invoke：安装已经下载完成的更新；仅允许 downloaded / error(install)。 */
export const UPDATE_INSTALL_CHANNEL = 'deckrush:update-install';

export type InstallUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'dismissed'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error';

export type InstallUpdateError = 'download' | 'install';

export interface InstallUpdateState {
  /** 单调递增；页面忽略比已显示版本更旧的快照。 */
  revision: number;
  status: InstallUpdateStatus;
  version?: string;
  /** 实际下载进度（0–100），只在 downloading 时有意义。 */
  percent?: number;
  error?: InstallUpdateError;
}

export type UpdateStateListener = (state: InstallUpdateState) => void;
