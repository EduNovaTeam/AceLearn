/**
 * 预加载桥与主进程之间的「系统打开文档」消息名与类型。这里不 import 任何 Node/Electron 运行时模块，
 * 沙箱中的 preload 可以安全打包。页面拿到的字段见 NativeOpenItem。
 */
import type { NativeOpenItem } from '@/server/native-open';

/** invoke：显示原生文件选择器，所选文件与菜单打开共用队列。 */
export const NATIVE_OPEN_DIALOG_CHANNEL = 'deckrush:native-open:dialog';
/** invoke：当前等待处理的文档（不会移除，处理完由 acknowledge 释放）。 */
export const NATIVE_OPEN_PENDING_CHANNEL = 'deckrush:native-open:pending';
/** invoke：页面处理成功或失败后释放一个文档 id。 */
export const NATIVE_OPEN_ACK_CHANNEL = 'deckrush:native-open:ack';
/** 主进程 → 页面：有新文档进入队列。参数是当时的完整 pending 列表。 */
export const NATIVE_OPEN_AVAILABLE_CHANNEL = 'deckrush:native-open:available';

export type NativeOpenItems = NativeOpenItem[];
export type NativeOpenAvailableListener = (documents: NativeOpenItems) => void;
export type { NativeOpenItem };
