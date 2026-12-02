// 问答里对一「页」的称呼：PDF / PPT / Word 是「第 n 页」，Markdown 是该节的标题。LearningArea 按课件类型提供，
// 对话里的页标签、聚焦页引用、回答里的 [[p:n]] 页面链接与它们的读屏说明都经这里取；页数决定哪些页码能成为链接。
import { computed, inject } from 'vue'
import { t } from '@/i18n/Index.js'

export const PAGE_LABEL = Symbol('pageLabel')
export const PAGE_COUNT = Symbol('pageCount')

/** @returns {(page: number) => string} */
export function usePageLabel() {
  return inject(PAGE_LABEL, page => t('chat.pageBadge', { page }))
}

/** Pages of the open courseware (0 outside a learning area: no page links). @returns {import('vue').Ref<number>} */
export function usePageCount() {
  return inject(PAGE_COUNT, computed(() => 0))
}
