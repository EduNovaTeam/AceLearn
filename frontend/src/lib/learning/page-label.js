// 问答里对一「页」的称呼：PDF / PPT / Word 是「第 n 页」，Markdown 是该节的标题。LearningArea 按课件类型提供，
// 对话里的页标签、聚焦页引用与它们的读屏说明都经这里取。
import { inject } from 'vue'
import { t } from '@/i18n/Index.js'

export const PAGE_LABEL = Symbol('pageLabel')

/** @returns {(page: number) => string} */
export function usePageLabel() {
  return inject(PAGE_LABEL, page => t('chat.pageBadge', { page }))
}
