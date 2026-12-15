import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { quoteFromSelection } from '@/lib/learning/quotes.js'

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

/**
 * Text selected in a quote source inside `root` (a preview page or the focused page's explanation)
 * becomes a pending selection with a 「引用」 button beside its end; the button adds the quote.
 * `action` is { quote, x, y } in `root` coordinates, or null. The button must carry
 * `data-quote-action` so pressing it keeps the selection.
 * @param {import('vue').Ref<HTMLElement|null>} root
 * @param {{ onQuote(quote): void, onPreview(quote|null): void, enabled?(): boolean }} handlers
 *   `enabled` false (the chat column is turned off) offers no 「引用」 button.
 */
export function useQuoteSelection(root, { onQuote, onPreview, enabled = () => true }) {
  const action = ref(null)
  let selecting = false
  let anchor = null

  // The chat shows the pending selection as a dashed pre-quote until 「引用」 is clicked or it goes away.
  watch(() => action.value?.quote ?? null, quote => onPreview(quote))

  function dismiss() {
    action.value = null
    anchor = null
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (event.target.closest?.('[data-quote-action]')) return
    selecting = true
  }

  function onPointerUp() {
    if (!selecting) return
    selecting = false
    // Let the browser finish updating the selection (double-click word selection, etc.).
    setTimeout(capture, 0)
  }

  function capture() {
    const host = root.value
    if (!host || !enabled()) return
    const selection = window.getSelection()
    const quote = quoteFromSelection(selection, host)
    if (!quote) {
      dismiss()
      return
    }
    const range = selection.getRangeAt(0)
    const rects = [...range.getClientRects()].filter(rect => rect.width && rect.height)
    const last = rects[rects.length - 1]
    if (!last) return
    const box = host.getBoundingClientRect()
    anchor = range.startContainer
    action.value = {
      quote,
      x: clamp(last.right - box.left + 8, 8, Math.max(8, box.width - 88)),
      y: clamp(last.top + last.height / 2 - box.top - 16, 8, Math.max(8, box.height - 40)),
    }
  }

  function apply(quote) {
    dismiss()
    if (!quote) return
    window.getSelection()?.removeAllRanges()
    onQuote(quote)
  }

  function confirm() { apply(action.value?.quote) }

  // Keyboard selection has no pointerup, and Shift+Arrow can change a previously previewed range.
  function quoteCurrent() {
    if (enabled() && root.value) apply(quoteFromSelection(window.getSelection(), root.value))
  }

  // A collapsed selection, or one that moved out of the learning area, drops the button.
  function onSelectionChange() {
    if (!action.value) return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !root.value?.contains(selection.anchorNode)) dismiss()
  }

  // The button is placed next to the text: scrolling the text away leaves it behind.
  function onScroll(event) {
    if (action.value && anchor && event.target instanceof Node && event.target.contains(anchor)) dismiss()
  }

  onMounted(() => {
    root.value?.addEventListener('pointerdown', onPointerDown, true)
    root.value?.addEventListener('scroll', onScroll, true)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    document.addEventListener('selectionchange', onSelectionChange)
  })
  onBeforeUnmount(() => {
    root.value?.removeEventListener('pointerdown', onPointerDown, true)
    root.value?.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerUp)
    document.removeEventListener('selectionchange', onSelectionChange)
  })

  return { action, confirm, quoteCurrent, dismiss }
}
