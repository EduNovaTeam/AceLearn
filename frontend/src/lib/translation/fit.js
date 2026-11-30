// 译文排进原文的位置后，文字往往比原文长：按比例缩小字号，直到不超出原文占的高度（最小缩到 MIN_FIT）。

export const MIN_FIT = 0.5

/**
 * @param {{ measure(): number, limit: number, apply(scale: number): void, min?: number }} options
 *   measure 返回当前内容高度，apply 按比例设置字号（1 = 原字号）。
 * @returns {number} 最终比例
 */
export function shrinkToFit({ measure, limit, apply, min = MIN_FIT }) {
  let scale = 1
  apply(scale)
  for (let step = 0; step < 6; step++) {
    const height = measure()
    if (!(limit > 0) || height <= limit + 1 || scale <= min) break
    scale = Math.max(min, scale * Math.min(0.95, Math.sqrt(limit / height)))
    apply(scale)
  }
  return scale
}
