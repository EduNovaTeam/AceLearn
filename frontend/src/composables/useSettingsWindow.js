import { onScopeDispose } from 'vue'

// The desktop app owns the native window. Vite and browser acceptance use the same page in a named popup.
let popup = null
export function openSettingsWindow() {
  if (window.deckrush?.openSettings) return window.deckrush.openSettings()
  if (!popup || popup.closed) popup = window.open('/settings', 'acelearn-settings', 'popup,width=820,height=640')
  popup?.focus()
}

// Only exchange navigation preferences and invalidations, never model credentials or session data.
// The reader remains the sole owner of the learning store and its layout write queue.
export function useSettingsChannel(receive) {
  const channel = new BroadcastChannel('acelearn-settings')
  channel.onmessage = ({ data }) => receive(data)
  onScopeDispose(() => channel.close())
  return data => channel.postMessage(data)
}
