/** 送进模型的图片（课件页截图、提问附带的截图）：只收 PNG / JPEG，单张不超过 2 MB。 */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/** 一个问题最多附带的截图张数（对话输入框的「截图」；前端 MAX_SCREENSHOTS 与之一致）。 */
export const MAX_QUESTION_SCREENSHOTS = 3;

export type ImageMediaType = 'image/png' | 'image/jpeg';

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** 按文件头识别 PNG / JPEG；其它内容返回 null。 */
export function imageMediaType(bytes: Uint8Array): ImageMediaType | null {
  if (bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}
