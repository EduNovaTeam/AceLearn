/**
 * 设置·学习记忆 tab 的状态与动作（画像条目 + 记忆片段管理）。
 *
 * 契约：
 * - 画像条目只「停用」不删除；记忆片段才删除。
 * - 写动作只把接口返回的那一行就地合并（含跨槽联动停用 id），只有已展开条目的
 *   证据区会在改值/回滚后单独重取。
 * - 二次确认是 5 秒自动复位的 per-item token。
 * - 记忆/个性化开关来自 /api/settings（capabilities），不在这里读写。
 */
import { computed, reactive, ref } from 'vue'
import { formatDate, parseUtcDate } from '@/utils/DateTime.js'
import { t } from '@/i18n/Index.js'
import {
  apiDeleteMemoryChunk,
  apiDeleteProfileSlotEvidence,
  apiGetProfile,
  apiGetProfileSlotEvidence,
  apiRestoreProfileSlotValue,
  apiUpdateProfileSlot,
} from '@/api/Index.js'

export function formatRelative(value) {
  const date = parseUtcDate(value)
  if (!date) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000))
  if (diffSec < 60) return t('runtime.userSettings.justNow')
  if (diffSec < 3600) return t('runtime.userSettings.minutesAgo', { count: Math.floor(diffSec / 60) })
  if (diffSec < 86400) return t('runtime.userSettings.hoursAgo', { count: Math.floor(diffSec / 3600) })
  if (diffSec < 86400 * 30) return t('runtime.userSettings.daysAgo', { count: Math.floor(diffSec / 86400) })
  return formatDate(date, { placeholder: '' })
}

function safeMessage(message, type, text) {
  const fn = message?.[type]
  if (typeof fn === 'function') fn(text)
}

const AUDIT_ACTION_KEYS = {
  add_profile_fact: 'runtime.audit.created',
  slot_profile_fact: 'runtime.audit.updated',
  supersede_cross_slot: 'runtime.audit.crossSlot',
  unlink_profile_evidence: 'runtime.audit.unlink',
  edit_profile_slot: 'runtime.audit.edit',
  manage_profile_slot: 'runtime.audit.manage',
  restore_profile_slot_value: 'runtime.audit.restore',
  add_profile_slot: 'runtime.audit.add',
  repair_test_pollution: 'runtime.audit.repair',
  deactivate_slot_sibling: 'runtime.audit.deactivated',
  delete_profile_fact: 'runtime.audit.deleted',
  memory_merge: 'runtime.audit.merge',
  memory_replace: 'runtime.audit.replaced',
  memory_deprecate: 'runtime.audit.deprecated',
  memory_conflict: 'runtime.audit.conflict',
  memory_archive: 'runtime.audit.archived',
  memory_support_withdrawn: 'runtime.audit.withdrawn',
  memory_decay: 'runtime.audit.decayed',
}

export function auditActionLabel(action) {
  return AUDIT_ACTION_KEYS[action] ? t(AUDIT_ACTION_KEYS[action]) : action || ''
}

export function useUserSettings({ message, onProfileReloaded } = {}) {
  const profileLoading = ref(false)
  const profileError = ref('')
  const memoryChunks = ref([])
  const memoryChunkCount = ref(0)
  const profileSlots = ref([])
  const profileSlotFamilies = ref([])
  const confirmingId = ref('')
  const deletingId = ref('')
  let confirmResetTimer = null

  const activeSlotCount = computed(
    () => profileSlots.value.filter(slot => !slot?.status || slot.status === 'active').length,
  )
  const pausedSlotCount = computed(
    () => profileSlots.value.filter(slot => slot?.status && slot.status !== 'active').length,
  )
  function isActiveSlot(slot) {
    return !slot?.status || slot.status === 'active'
  }

  // ── Detailed management: disable / restore / edit value / confidence ─────
  // One writer per slot. The value is the evidence ref being removed, or '' for a slot update.
  const slotWrites = reactive(new Map())
  const slotEditingId = ref('')
  const slotEditDraft = ref('')
  let editGeneration = 0

  function beginSlotEdit(slot) {
    if (!slot?.fact_id) return
    editGeneration++
    slotEditingId.value = String(slot.fact_id)
    slotEditDraft.value = String(slot.value || '')
  }

  function cancelSlotEdit() {
    slotEditingId.value = ''
    slotEditDraft.value = ''
  }

  const slotEvidence = ref(new Map())
  const evidenceConfirmingId = ref('')
  let evidenceConfirmTimer = null

  function evidenceToken(factId, refKey) {
    return `evi:${factId}:${refKey}`
  }

  function evidenceCountOf(row) {
    if (!row || typeof row !== 'object') return null
    if (typeof row.evidence_count === 'number') return row.evidence_count
    const raw = row.source_event_ids
    if (Array.isArray(raw)) return raw.length
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) return parsed.length
      } catch (_) { return null }
    }
    return null
  }

  function mergeSavedSlot(factId, saved) {
    if (!saved || typeof saved !== 'object') return
    // The server writes back exactly the edited row; ignore a mismatched id.
    const id = saved.id ?? saved.fact_id
    if (id && String(id) !== String(factId)) return
    profileSlots.value = profileSlots.value.map((slot) => {
      if (String(slot.fact_id) !== String(factId)) return slot
      const next = { ...slot }
      const content = saved.content ?? saved.value
      if (typeof content === 'string') next.value = content
      if (saved.status) next.status = saved.status
      if (typeof saved.memory_pipeline_managed === 'number') next.managed_by = saved.memory_pipeline_managed ? 'pipeline' : 'agent'
      if (typeof saved.confidence === 'number') {
        next.confidence = saved.confidence
        next.effective_confidence = saved.effective_confidence ?? saved.confidence
      }
      if (saved.updated_at) next.updated_at = saved.updated_at
      const evidenceCount = evidenceCountOf(saved)
      if (evidenceCount !== null) next.evidence_count = evidenceCount
      return next
    })
  }

  function refreshCachedEvidence(factId) {
    // Evict synchronously: a pre-write GET must no longer own this slot, even while
    // the replacement request is in flight. Never fetch an unopened slot.
    if (!slotEvidence.value.delete(String(factId))) return
    return loadSlotEvidence(factId)
  }

  function mergeCrossSlotSuperseded(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return
    const superseded = new Set(ids.map(id => String(id)))
    profileSlots.value = profileSlots.value.map(slot =>
      (superseded.has(String(slot.fact_id)) && isActiveSlot(slot) ? { ...slot, status: 'outdated' } : slot))
    for (const id of superseded) {
      resetConfirm(id)
      void refreshCachedEvidence(id)
    }
  }

  async function writeSlot(factId, send, errorKey, deletingRef = '') {
    if (!factId || slotWrites.has(factId)) return false
    // A write may reassign superseded:<index>. Invalidate the confirmation before sending
    // and keep this slot locked until the new evidence has replaced those indices.
    resetEvidenceConfirm(factId)
    slotWrites.set(factId, deletingRef)
    try {
      const res = await send()
      if (res.ok) {
        mergeSavedSlot(factId, res.slot ?? res.removed)
        mergeCrossSlotSuperseded(res.slot?.cross_slot_superseded_ids)
      } else {
        safeMessage(message, 'error', res.error || t(errorKey))
        if (res.status !== 409) return false
      }
      // A conflict means another writer changed the displayed history. Show the new
      // value and evidence together, but never replay the action on the new version.
      await refreshCachedEvidence(factId)
      return res.ok
    } finally {
      slotWrites.delete(factId)
    }
  }

  async function applySlotPatch(factId, changes) {
    const generation = editGeneration
    const draft = slotEditDraft.value
    const done = await writeSlot(factId, () => apiUpdateProfileSlot(factId, changes), 'transport.profileItemUpdate')
    if (done && (changes.value || changes.status) && slotEditingId.value === String(factId)
      && generation === editGeneration && draft === slotEditDraft.value) cancelSlotEdit()
    return done
  }

  async function confirmSlotStatus(factId, status) {
    const done = await applySlotPatch(factId, { status })
    if (done) {
      resetConfirm(factId)
      safeMessage(message, 'success', status === 'active'
        ? t('runtime.userSettings.restored') : t('runtime.userSettings.disabled'))
    }
    return done
  }

  async function saveSlotValue(factId) {
    if (!factId || slotEditingId.value !== String(factId)) return false
    const value = String(slotEditDraft.value || '').trim()
    if (!value) {
      safeMessage(message, 'error', t('runtime.userSettings.required'))
      return false
    }
    const done = await applySlotPatch(factId, { value })
    if (done) safeMessage(message, 'success', t('runtime.userSettings.savedHistory'))
    return done
  }

  async function nudgeSlotConfidence(factId, delta) {
    if (!factId) return false
    const done = await applySlotPatch(factId, { confidence_delta: delta })
    if (done) {
      safeMessage(message, 'success',
        delta > 0 ? t('runtime.userSettings.confidenceUp') : t('runtime.userSettings.confidenceDown'))
    }
    return done
  }

  async function restoreSlotHistory(factId, index) {
    const version = slotEvidence.value.get(String(factId))?.version
    if (!version) return false
    const done = await writeSlot(factId, () => apiRestoreProfileSlotValue(factId, index, version), 'transport.historyRestore')
    if (done) safeMessage(message, 'success', t('runtime.userSettings.restoreHistory'))
    return done
  }

  async function loadSlotEvidence(factId) {
    if (!factId) return
    const key = String(factId)
    const current = slotEvidence.value.get(key)
    if (current && !current.error) return
    resetEvidenceConfirm(factId)
    // Each request owns its cache entry. A refresh only evicts this slot; a full reload clears all.
    const entry = reactive({ loading: true, items: [], version: '', error: '' })
    slotEvidence.value.set(key, entry)
    const { ok, evidence, error } = await apiGetProfileSlotEvidence(factId)
    if (slotEvidence.value.get(key) !== entry) return
    if (ok && Array.isArray(evidence?.evidence) && evidence.evidence_version) {
      mergeSavedSlot(factId, evidence)
      entry.items = evidence.evidence
      entry.version = evidence.evidence_version
    } else {
      entry.error = error || t('runtime.userSettings.evidenceLoad')
    }
    entry.loading = false
  }

  function resetEvidenceConfirm(factId) {
    if (factId && !evidenceConfirmingId.value.startsWith(evidenceToken(factId, ''))) return
    evidenceConfirmingId.value = ''
    if (evidenceConfirmTimer) {
      clearTimeout(evidenceConfirmTimer)
      evidenceConfirmTimer = null
    }
  }

  function requestDeleteEvidence(factId, refKey) {
    if (slotWrites.has(factId)) return
    const token = evidenceToken(factId, refKey)
    resetEvidenceConfirm()
    evidenceConfirmingId.value = token
    evidenceConfirmTimer = setTimeout(() => {
      if (evidenceConfirmingId.value === token) evidenceConfirmingId.value = ''
      evidenceConfirmTimer = null
    }, 5000)
  }

  async function confirmDeleteEvidence(factId, refKey) {
    if (evidenceConfirmingId.value !== evidenceToken(factId, refKey)) return
    const version = slotEvidence.value.get(String(factId))?.version
    if (!version) return
    const done = await writeSlot(factId, () => apiDeleteProfileSlotEvidence(factId, refKey, version), 'transport.evidenceDelete', refKey)
    if (done) safeMessage(message, 'success', t('runtime.userSettings.deleted'))
  }

  // ── Memory chunks: two-step delete ───────────────────────────────────────
  function resetConfirm(factId) {
    resetEvidenceConfirm(factId)
    if (factId && confirmingId.value !== `slot:${factId}`) return
    confirmingId.value = ''
    if (confirmResetTimer) {
      clearTimeout(confirmResetTimer)
      confirmResetTimer = null
    }
  }

  function requestDelete(kind, id) {
    const token = `${kind}:${id}`
    resetConfirm()
    confirmingId.value = token
    confirmResetTimer = setTimeout(() => {
      if (confirmingId.value === token) confirmingId.value = ''
      confirmResetTimer = null
    }, 5000)
  }

  async function confirmDelete(kind, id) {
    if (kind !== 'chunk' || !id) return
    const token = `${kind}:${id}`
    deletingId.value = token
    try {
      const res = await apiDeleteMemoryChunk(id)
      if (!res.ok) {
        safeMessage(message, 'error', res.error || t('transport.memoryDelete'))
        return
      }
      memoryChunks.value = memoryChunks.value.filter(chunk => chunk.id !== id)
      memoryChunkCount.value = memoryChunks.value.length
      safeMessage(message, 'success', t('runtime.userSettings.deleted'))
      resetConfirm()
    } finally {
      if (deletingId.value === token) deletingId.value = ''
    }
  }

  function chunkTypeLabel(type) {
    return type === 'harness_memory' ? t('settings.memory.typeHarness') : type || 'chunk'
  }

  // ── Load ─────────────────────────────────────────────────────────────────
  let profileGeneration = 0
  async function loadProfile() {
    const generation = ++profileGeneration
    profileLoading.value = true
    profileError.value = ''
    slotEvidence.value.clear()
    cancelSlotEdit()
    resetConfirm()
    if (typeof onProfileReloaded === 'function') onProfileReloaded()
    try {
      const res = await apiGetProfile()
      if (generation !== profileGeneration) return
      if (!res.ok) {
        profileError.value = res.error || t('transport.profileLoad')
        return
      }
      const profile = res.profile || {}
      profileSlots.value = Array.isArray(profile.profile_slots) ? profile.profile_slots : []
      profileSlotFamilies.value = Array.isArray(profile.profile_slot_families) ? profile.profile_slot_families : []
      memoryChunks.value = Array.isArray(profile.memory_chunks) ? profile.memory_chunks : []
      memoryChunkCount.value = memoryChunks.value.length
    } finally {
      if (generation === profileGeneration) profileLoading.value = false
    }
  }

  return {
    profileLoading,
    profileError,
    memoryChunks,
    memoryChunkCount,
    profileSlots,
    profileSlotFamilies,
    activeSlotCount,
    pausedSlotCount,
    isActiveSlot,
    slotWrites,
    slotEditingId,
    slotEditDraft,
    beginSlotEdit,
    cancelSlotEdit,
    confirmSlotStatus,
    saveSlotValue,
    nudgeSlotConfidence,
    restoreSlotHistory,
    slotEvidence,
    evidenceConfirmingId,
    loadSlotEvidence,
    requestDeleteEvidence,
    confirmDeleteEvidence,
    resetEvidenceConfirm,
    evidenceToken,
    confirmingId,
    deletingId,
    resetConfirm,
    requestDelete,
    confirmDelete,
    chunkTypeLabel,
    loadProfile,
  }
}
