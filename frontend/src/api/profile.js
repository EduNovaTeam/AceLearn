import { t } from '@/i18n/Index.js'
import { http, errorText } from './http.js'

function networkError(err, fallbackKey) {
  return { ok: false, status: 0, error: t(err?.code === 'ECONNABORTED' ? 'transport.timeout' : fallbackKey) }
}

const slotPath = factId => `/api/profile/profile-slots/${encodeURIComponent(factId)}`

/** `GET /api/profile` — profile slots, families and memory chunks of the single local user. */
export async function apiGetProfile({ signal } = {}) {
  try {
    const resp = await http.get('/api/profile', { signal, validateStatus: () => true })
    const data = resp.data || {}
    if (resp.status === 200 && data.ok) return { ok: true, profile: data.data || {} }
    return { ok: false, status: resp.status, error: errorText(data, t('transport.profileLoad')) }
  } catch (err) {
    return networkError(err, 'transport.profileLoad')
  }
}

/** `DELETE /api/profile/memory-chunks/:chunkId`. */
export async function apiDeleteMemoryChunk(chunkId) {
  try {
    const resp = await http.delete(`/api/profile/memory-chunks/${encodeURIComponent(chunkId)}`, { validateStatus: () => true })
    const data = resp.data || {}
    if (resp.status === 200 && data.ok) return { ok: true, chunk: data.data || {} }
    return { ok: false, status: resp.status, error: errorText(data, t('transport.memoryDelete')) }
  } catch (err) {
    return networkError(err, 'transport.memoryDelete')
  }
}

/** `PATCH /api/profile/profile-slots/:factId` — `{ value?, status?, confidence_delta? }`. */
export async function apiUpdateProfileSlot(factId, changes = {}) {
  try {
    const resp = await http.patch(slotPath(factId), changes, { validateStatus: () => true })
    const data = resp.data || {}
    if (resp.status === 200 && data.ok) return { ok: true, slot: data.data || {} }
    return { ok: false, status: resp.status, error: errorText(data, t('transport.profileItemUpdate')) }
  } catch (err) {
    return networkError(err, 'transport.profileItemUpdate')
  }
}

/** `POST /api/profile/profile-slots/:factId/restore` — rolls back the displayed version of `superseded[index]`. */
export async function apiRestoreProfileSlotValue(factId, index, evidenceVersion) {
  try {
    const resp = await http.post(`${slotPath(factId)}/restore`, { index, evidence_version: evidenceVersion }, { validateStatus: () => true })
    const data = resp.data || {}
    if (resp.status === 200 && data.ok) return { ok: true, slot: data.data || {} }
    return { ok: false, status: resp.status, error: errorText(data, t('transport.historyRestore')) }
  } catch (err) {
    return networkError(err, 'transport.historyRestore')
  }
}

/** `GET /api/profile/profile-slots/:factId/evidence` — current value, evidence and their shared version. */
export async function apiGetProfileSlotEvidence(factId) {
  try {
    const resp = await http.get(`${slotPath(factId)}/evidence`, { validateStatus: () => true })
    const data = resp.data || {}
    if (resp.status === 200 && data.ok) return { ok: true, evidence: data.data || {} }
    return { ok: false, status: resp.status, error: errorText(data, t('transport.profileEvidenceLoad')) }
  } catch (err) {
    return networkError(err, 'transport.profileEvidenceLoad')
  }
}

/** `DELETE /api/profile/profile-slots/:factId/evidence` with body `{ref, evidence_version}`. */
export async function apiDeleteProfileSlotEvidence(factId, ref, evidenceVersion) {
  try {
    const resp = await http.delete(`${slotPath(factId)}/evidence`, {
      data: { ref, evidence_version: evidenceVersion }, validateStatus: () => true,
    })
    const data = resp.data || {}
    if (resp.status === 200 && data.ok) return { ok: true, removed: data.data || {} }
    return { ok: false, status: resp.status, error: errorText(data, t('transport.evidenceDelete')) }
  } catch (err) {
    return networkError(err, 'transport.evidenceDelete')
  }
}
