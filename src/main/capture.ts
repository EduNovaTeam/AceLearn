/**
 * 对话输入框「截图」的主进程实现。渲染进程经 preload 暴露的 window.deckrush.captureRegion 给出视口里的选区
 * （CSS 像素），这里按页面缩放换算成 capturePage 使用的 DIP 矩形，由 Chromium 按屏幕实际像素原样截取（PDF 画布、
 * Office 预览、译文层与高亮都在内），再缩到长边不超过 MAX_CAPTURE_SIDE，编码为不超过 2 MB 的 PNG（放不下时 JPEG）。
 */
import type { NativeImage, Rectangle, WebContents } from 'electron';
import { MAX_IMAGE_BYTES } from '@/lib/images';

export const CAPTURE_CHANNEL = 'deckrush:capture-region';
/** 截图长边上限（像素）：再大对模型看清课件没有帮助，只会占满 2 MB 与图片 token。 */
export const MAX_CAPTURE_SIDE = 1600;
const JPEG_QUALITY = 90;
/** 选区坐标上限（CSS 像素），只用来挡掉明显无效的输入。 */
const MAX_COORDINATE = 100_000;

export interface CaptureRect { x: number; y: number; width: number; height: number }
export interface CapturedImage { mediaType: 'image/png' | 'image/jpeg'; data: Uint8Array }
export type CaptureTarget = Pick<WebContents, 'capturePage' | 'getZoomFactor'>;

/** 渲染进程传来的选区：四个有限数，宽高至少 1 像素，不越出视口坐标范围。 */
export function captureRect(value: unknown): CaptureRect {
  const rect = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const numbers = [rect['x'], rect['y'], rect['width'], rect['height']];
  if (!numbers.every(item => typeof item === 'number' && Number.isFinite(item))) throw new Error('Invalid capture region.');
  const [x, y, width, height] = numbers as number[];
  if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > MAX_COORDINATE || y + height > MAX_COORDINATE) {
    throw new Error('Invalid capture region.');
  }
  return { x, y, width, height };
}

/** CSS 像素选区 → capturePage 的 DIP 矩形：页面缩放后 1 CSS 像素 = zoomFactor DIP，边缘向外取整。 */
export function dipRect(rect: CaptureRect, zoomFactor: number): Rectangle {
  const left = Math.floor(rect.x * zoomFactor), top = Math.floor(rect.y * zoomFactor);
  const right = Math.ceil((rect.x + rect.width) * zoomFactor), bottom = Math.ceil((rect.y + rect.height) * zoomFactor);
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

function encode(image: NativeImage): CapturedImage {
  const png = image.toPNG();
  if (png.length <= MAX_IMAGE_BYTES) return { mediaType: 'image/png', data: png };
  const jpeg = image.toJPEG(JPEG_QUALITY);
  if (jpeg.length <= MAX_IMAGE_BYTES) return { mediaType: 'image/jpeg', data: jpeg };
  throw new Error('The screenshot is too large.');
}

/** 截取窗口里的一块区域（ipcMain 处理函数调用；调用方先确认发送方是本应用的页面）。 */
export async function captureRegion(target: CaptureTarget, value: unknown): Promise<CapturedImage> {
  const captured = await target.capturePage(dipRect(captureRect(value), target.getZoomFactor()));
  if (captured.isEmpty()) throw new Error('Nothing was captured.');
  // capturePage 的结果是屏幕像素（高分屏下是 DIP 的倍数），按像素尺寸缩放。
  const { width, height } = captured.getSize();
  const scale = Math.min(1, MAX_CAPTURE_SIDE / Math.max(width, height));
  const image = scale < 1
    ? captured.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' })
    : captured;
  return encode(image);
}
