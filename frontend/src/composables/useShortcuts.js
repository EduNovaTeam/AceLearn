import { onBeforeUnmount, onMounted } from 'vue'
import { shortcutAction } from '@/lib/shortcuts.js'

// Bind commands only for the lifetime of the owning view. Never register OS-global shortcuts.
export function useShortcuts(handlers, enabled) {
  function keydown(event) {
    const action = shortcutAction(event)
    if (!action || !handlers[action]) return
    if (document.querySelector('[aria-modal="true"], .region-shot, .page-menu-trigger.open, .n-base-selection--active, .doc-page-input, .nw-tab-strip.sorting, .side-slot.resizing')) return
    // Switching the active conversation or session would discard the edit draft. Attachments still target it.
    if (action !== 'capture' && action !== 'quote' && document.querySelector('.question-editor')) return
    event.preventDefault()
    if (!event.repeat && enabled(action)) handlers[action]()
  }
  onMounted(() => window.addEventListener('keydown', keydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', keydown))
}
