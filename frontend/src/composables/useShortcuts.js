import { computed, onBeforeUnmount, onMounted } from 'vue'
import { resolveShortcuts, shortcutAction } from '@/lib/shortcuts.js'
import { useAppSettings } from './useAppSettings.js'

const { settings } = useAppSettings()
export const bindings = computed(() => resolveShortcuts(settings.value?.shortcuts))

// Both the composer and in-place editor must consume the same bindings before the window handler.
export function questionKeydown(event, submit) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  const action = shortcutAction(event, bindings.value)
  if (action === 'send') {
    event.preventDefault()
    if (!event.repeat) submit()
  } else if (action === 'newline') {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) return
    event.preventDefault()
    const input = event.target
    if (input.maxLength >= 0 && input.value.length - (input.selectionEnd - input.selectionStart) >= input.maxLength) return
    input.setRangeText('\n', input.selectionStart, input.selectionEnd, 'end')
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertLineBreak' }))
  } else if (!action && event.key === 'Enter') {
    event.preventDefault()
  }
}

// Bind commands only for the lifetime of the owning view. Never register OS-global shortcuts.
export function useShortcuts(handlers, enabled) {
  function keydown(event) {
    const action = shortcutAction(event, bindings.value)
    if (!action || !handlers[action]) return
    // A popover's panel remains mounted during leave. Only the expanded trigger owns the keys.
    if (document.querySelector('[aria-modal="true"], .region-shot, .page-menu-trigger.open, .doc-outline-trigger[aria-expanded="true"], .n-base-selection--active, .doc-page-input, .nw-tab-strip.sorting, .side-slot.resizing')) return
    // Switching the active conversation or session would discard the edit draft. Attachments still target it.
    if (action !== 'capture' && action !== 'quote' && document.querySelector('.question-editor')) return
    event.preventDefault()
    if (!event.repeat && enabled(action)) handlers[action]()
  }
  onMounted(() => window.addEventListener('keydown', keydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', keydown))
}
