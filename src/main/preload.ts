/**
 * 预加载脚本（sandbox + contextIsolation）：页面只拿到三个能力 ——
 * window.deckrush.captureRegion(rect)：请主进程截取窗口里的一块区域（对话输入框的「截图」，rect 为视口 CSS 像素）；
 * window.deckrush.filePath(file)：用户选中或拖进来的课件在磁盘上的路径（只记录路径，不复制文件）；
 * window.deckrush.checkForUpdate()：启动时新版本检查的结果（{ version, url } 或 null）。
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { CAPTURE_CHANNEL, type CaptureRect, type CapturedImage } from './capture';
import { UPDATE_CHANNEL, type AvailableUpdate } from './update';

contextBridge.exposeInMainWorld('deckrush', {
  captureRegion: (rect: CaptureRect): Promise<CapturedImage> => ipcRenderer.invoke(CAPTURE_CHANNEL, rect),
  filePath: (file: File): string => webUtils.getPathForFile(file),
  checkForUpdate: (): Promise<AvailableUpdate | null> => ipcRenderer.invoke(UPDATE_CHANNEL),
});
