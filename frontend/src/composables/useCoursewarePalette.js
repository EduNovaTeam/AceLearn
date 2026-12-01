// 「课件使用主题配色」打开时当前主题的课件配色（lib/documents/theme-colors.js），关闭时为 null。
// 设置或主题变化时重新计算；用 `palette.value?.key` 判断是否需要重画。
import { computed } from 'vue'
import { useAppSettings } from '@/composables/useAppSettings.js'
import { useThemeRuntime } from '@/theme/ThemeRuntime.js'
import { readingSettings } from '@/lib/learning/reading-settings.js'
import { coursewarePalette } from '@/lib/documents/theme-colors.js'

export function useCoursewarePalette() {
  const { settings } = useAppSettings()
  const theme = useThemeRuntime()
  return computed(() => (readingSettings(settings.value).themedDocuments ? coursewarePalette(theme) : null))
}
