/**
 * 预加载脚本（sandbox + contextIsolation）：页面只拿到这些能力 ——
 * window.deckrush.captureRegion(rect)：请主进程截取窗口里的一块区域（对话输入框的「截图」，rect 为视口 CSS 像素）；
 * window.deckrush.filePath(file)：用户选中或拖进来的课件在磁盘上的路径（只记录路径，不复制文件）；
 * window.deckrush.checkForUpdate()：启动时新版本检查的结果（{ version, url } 或 null）；
 * window.deckrush.pendingDocuments()：系统（文件管理器、命令行、File→Open）打开、等待处理的新文档；
 * window.deckrush.onDocumentsAvailable(fn)：有新文档时通知，返回取消订阅函数；
 * window.deckrush.acknowledgeDocument(id)：处理成功或失败后释放该文档的随机读取凭证。
 *
 * 文档只传元数据与同源读取地址，文件字节不经 IPC。
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { CAPTURE_CHANNEL, type CaptureRect, type CapturedImage } from './capture';
import {
  NATIVE_OPEN_ACK_CHANNEL,
  NATIVE_OPEN_AVAILABLE_CHANNEL,
  NATIVE_OPEN_PENDING_CHANNEL,
  type NativeOpenAvailableListener,
  type NativeOpenItems,
  type NativeOpenItem,
} from './native-open-protocol';
import { UPDATE_CHANNEL, type AvailableUpdate } from './update';

contextBridge.exposeInMainWorld('deckrush', {
  captureRegion: (rect: CaptureRect): Promise<CapturedImage> => ipcRenderer.invoke(CAPTURE_CHANNEL, rect),
  filePath: (file: File): string => webUtils.getPathForFile(file),
  checkForUpdate: (): Promise<AvailableUpdate | null> => ipcRenderer.invoke(UPDATE_CHANNEL),
  pendingDocuments: (): Promise<NativeOpenItems> => ipcRenderer.invoke(NATIVE_OPEN_PENDING_CHANNEL),
  onDocumentsAvailable: (callback: NativeOpenAvailableListener): (() => void) => {
    const listener = (_event: IpcRendererEvent, documents: NativeOpenItems) => callback(documents);
    ipcRenderer.on(NATIVE_OPEN_AVAILABLE_CHANNEL, listener);
    return () => { ipcRenderer.removeListener(NATIVE_OPEN_AVAILABLE_CHANNEL, listener); };
  },
  acknowledgeDocument: (id: string): Promise<void> => ipcRenderer.invoke(NATIVE_OPEN_ACK_CHANNEL, id),
});

export type { NativeOpenItem };
