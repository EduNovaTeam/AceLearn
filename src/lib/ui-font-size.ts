/** Base UI font size in CSS pixels. The slider uses whole pixels; typing preserves hundredths. */
export const UI_FONT_SIZE = { min: 12, max: 16, default: 14 } as const;

export function isUiFontSize(value: unknown): value is number {
  return typeof value === 'number' && value >= UI_FONT_SIZE.min && value <= UI_FONT_SIZE.max
    && Math.round(value * 100) / 100 === value;
}
