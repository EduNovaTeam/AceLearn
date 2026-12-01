/**
 * 预加载脚本（sandbox + contextIsolation）：页面只拿到一个能力 —— window.deckrush.captureRegion(rect)，
 * 请主进程截取窗口里的一块区域（对话输入框的「截图」，rect 为视口 CSS 像素）。
 */
import { contextBridge, ipcRenderer } from 'electron';
import { CAPTURE_CHANNEL, type CaptureRect, type CapturedImage } from './capture';

contextBridge.exposeInMainWorld('deckrush', {
  captureRegion: (rect: CaptureRect): Promise<CapturedImage> => ipcRenderer.invoke(CAPTURE_CHANNEL, rect),
});
