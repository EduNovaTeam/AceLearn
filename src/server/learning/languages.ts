/**
 * 课件「一键翻译」可选的语言（代码 → 写进提示词的英文名）。前端 `frontend/src/lib/translation/languages.js`
 * 的 TRANSLATION_LANGUAGES 必须是同一组代码（tests/server/translation.test.ts 检查）；界面上的语言名由前端
 * 按界面语言用 Intl.DisplayNames 显示。中文按书写系统区分简体（zh-Hans）与繁体（zh-Hant）。
 */
export const TRANSLATION_LANGUAGES: Readonly<Record<string, string>> = {
  'zh-Hans': 'Simplified Chinese',
  'zh-Hant': 'Traditional Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  pt: 'Portuguese',
  it: 'Italian',
  ru: 'Russian',
  uk: 'Ukrainian',
  pl: 'Polish',
  nl: 'Dutch',
  tr: 'Turkish',
  ar: 'Arabic',
  hi: 'Hindi',
  th: 'Thai',
  vi: 'Vietnamese',
  id: 'Indonesian',
};

export function isTranslationLanguage(value: unknown): value is string {
  return typeof value === 'string' && Object.hasOwn(TRANSLATION_LANGUAGES, value);
}
