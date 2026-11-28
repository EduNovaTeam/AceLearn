// Vue 适配：把 { subscribe(listener) → unsubscribe, getSnapshot() } 形态的外部状态
// （SessionCoordinator、LearningController、PdfCanvasViewport）接成只读 shallowRef。
// source 可以是 store 本身、ref，或返回 store 的 getter；store 变化时自动重新订阅。
import { onScopeDispose, shallowRef, unref, watch } from 'vue'

export function useExternalStore(source) {
  const state = shallowRef(null)
  let unsubscribe = null
  const resolve = () => unref(typeof source === 'function' ? source() : source)
  watch(resolve, (store) => {
    unsubscribe?.()
    unsubscribe = null
    if (!store) {
      state.value = null
      return
    }
    state.value = store.getSnapshot()
    unsubscribe = store.subscribe(() => { state.value = store.getSnapshot() })
  }, { immediate: true, flush: 'sync' })
  onScopeDispose(() => {
    unsubscribe?.()
    unsubscribe = null
  })
  return state
}
