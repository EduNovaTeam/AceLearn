import { apiCall } from './http.js'
import { t } from '@/i18n/Index.js'

const bridge = () => window.deckrush

export const pendingNativeDocuments = () => bridge()?.pendingDocuments?.() ?? Promise.resolve([])
export const acknowledgeNativeDocument = id => bridge()?.acknowledgeDocument?.(id) ?? Promise.resolve()
export const onNativeDocumentsAvailable = callback => bridge()?.onDocumentsAvailable?.(callback) ?? (() => {})

export function readNativeDocument(document) {
  return apiCall('get', document.url, { responseType: 'blob', timeout: 0 }, t('workbench.storageFailed'))
}
