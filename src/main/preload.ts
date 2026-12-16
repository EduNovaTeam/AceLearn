/**
 * 预加载脚本（sandbox + contextIsolation）：页面只拿到这些能力 ——
 * window.deckrush.systemLanguages：操作系统首选语言列表，供翻译目标使用；
 * window.deckrush.openSettings()：打开或聚焦唯一的设置窗口；
 * window.deckrush.openSearch()：打开或聚焦搜索会话窗口；
 * window.deckrush.syncMenuLanguage(locale)：同步阅读页实际使用的界面语言；
 * window.deckrush.openDocuments()：打开系统课件选择器；
 * window.deckrush.captureRegion(rect)：请主进程截取窗口里的一块区域（对话输入框的「截图」，rect 为视口 CSS 像素）；
 * window.deckrush.filePath(file)：用户选中或拖进来的课件在磁盘上的路径（只记录路径，不复制文件）；
 * window.deckrush.checkForUpdate()：启动时新版本检查的结果（{ version, url, installable? } 或 null）；
 * window.deckrush.getUpdateState()：应用内更新当前状态的快照（不提供安装更新时 null）；
 * window.deckrush.onUpdateState(fn)：更新状态变化时通知，返回取消订阅函数；
 * window.deckrush.dismissUpdate()：本次启动不再提示更新；
 * window.deckrush.downloadUpdate()：用户同意后下载已发现的更新；
 * window.deckrush.installUpdate()：安装已下载完成的更新（非静默 NSIS，覆盖当前安装目录）；
 * window.deckrush.pendingDocuments()：系统（文件管理器、命令行、File→Open）打开、等待处理的新文档；
 * window.deckrush.onDocumentsAvailable(fn)：有新文档时通知，返回取消订阅函数；
 * window.deckrush.acknowledgeDocument(id)：处理成功或失败后释放该文档的随机读取凭证。
 *
 * 文档只传元数据与同源读取地址，文件字节不经 IPC；更新状态只有版本、进度与错误类别，页面不能指定 URL、路径或版本。
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { CAPTURE_CHANNEL, type CaptureRect, type CapturedImage } from './capture';
import {
  NATIVE_OPEN_ACK_CHANNEL,
  NATIVE_OPEN_AVAILABLE_CHANNEL,
  NATIVE_OPEN_DIALOG_CHANNEL,
  NATIVE_OPEN_PENDING_CHANNEL,
  type NativeOpenAvailableListener,
  type NativeOpenItems,
  type NativeOpenItem,
} from './native-open-protocol';
import { MENU_LANGUAGE_CHANNEL, OPEN_SEARCH_CHANNEL, OPEN_SETTINGS_CHANNEL, SYSTEM_LANGUAGES_ARG } from './window-protocol';
import { UPDATE_CHANNEL, type AvailableUpdate } from './update';
import {
  UPDATE_DISMISS_CHANNEL,
  UPDATE_DOWNLOAD_CHANNEL,
  UPDATE_GET_STATE_CHANNEL,
  UPDATE_INSTALL_CHANNEL,
  UPDATE_STATE_CHANNEL,
  type InstallUpdateState,
  type UpdateStateListener,
} from './update-protocol';

contextBridge.exposeInMainWorld('deckrush', {
  systemLanguages: process.argv.find(arg => arg.startsWith(SYSTEM_LANGUAGES_ARG))
    ?.slice(SYSTEM_LANGUAGES_ARG.length).split(','),
  openSettings: (): Promise<void> => ipcRenderer.invoke(OPEN_SETTINGS_CHANNEL),
  openSearch: (): Promise<void> => ipcRenderer.invoke(OPEN_SEARCH_CHANNEL),
  syncMenuLanguage: (locale: 'zh-CN' | 'en'): Promise<void> => ipcRenderer.invoke(MENU_LANGUAGE_CHANNEL, locale),
  openDocuments: (): Promise<void> => ipcRenderer.invoke(NATIVE_OPEN_DIALOG_CHANNEL),
  captureRegion: (rect: CaptureRect): Promise<CapturedImage> => ipcRenderer.invoke(CAPTURE_CHANNEL, rect),
  filePath: (file: File): string => webUtils.getPathForFile(file),
  checkForUpdate: (): Promise<AvailableUpdate | null> => ipcRenderer.invoke(UPDATE_CHANNEL),
  getUpdateState: (): Promise<InstallUpdateState | null> => ipcRenderer.invoke(UPDATE_GET_STATE_CHANNEL),
  onUpdateState: (callback: UpdateStateListener): (() => void) => {
    const listener = (_event: IpcRendererEvent, state: InstallUpdateState) => callback(state);
    ipcRenderer.on(UPDATE_STATE_CHANNEL, listener);
    return () => { ipcRenderer.removeListener(UPDATE_STATE_CHANNEL, listener); };
  },
  dismissUpdate: (): Promise<void> => ipcRenderer.invoke(UPDATE_DISMISS_CHANNEL),
  downloadUpdate: (): Promise<void> => ipcRenderer.invoke(UPDATE_DOWNLOAD_CHANNEL),
  installUpdate: (): Promise<void> => ipcRenderer.invoke(UPDATE_INSTALL_CHANNEL),
  pendingDocuments: (): Promise<NativeOpenItems> => ipcRenderer.invoke(NATIVE_OPEN_PENDING_CHANNEL),
  onDocumentsAvailable: (callback: NativeOpenAvailableListener): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on(NATIVE_OPEN_AVAILABLE_CHANNEL, listener);
    return () => { ipcRenderer.removeListener(NATIVE_OPEN_AVAILABLE_CHANNEL, listener); };
  },
  acknowledgeDocument: (id: string): Promise<void> => ipcRenderer.invoke(NATIVE_OPEN_ACK_CHANNEL, id),
});

export type { NativeOpenItem };
