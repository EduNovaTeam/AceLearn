import { onScopeDispose } from 'vue'

// Electron owns the desktop windows. In a browser, named popups keep the same query/drafts on refocus.
let settingsPopup, searchPopup
export function openSettingsWindow() {
  if (window.deckrush?.openSettings) return window.deckrush.openSettings()
  if (!settingsPopup || settingsPopup.closed) settingsPopup = window.open('/settings', 'acelearn-settings', 'popup,width=820,height=640')
  settingsPopup?.focus()
}

export function openSearchWindow() {
  if (window.deckrush?.openSearch) return window.deckrush.openSearch()
  if (!searchPopup || searchPopup.closed) searchPopup = window.open('/search', 'acelearn-search', 'popup,width=640,height=520')
  searchPopup?.focus()
}

// Share only invalidations, navigation preferences and the selected ID. The reader owns session transitions.
export function useWindowChannel(receive) {
  const channel = new BroadcastChannel('acelearn-windows')
  channel.onmessage = ({ data }) => receive(data)
  onScopeDispose(() => channel.close())
  return data => channel.postMessage(data)
}
