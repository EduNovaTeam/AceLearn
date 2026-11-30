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
import { computed, ref } from 'vue'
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
  const slotBusyId = ref('')
  const slotEditingId = ref('')
  const slotEditDraft = ref('')

  function beginSlotEdit(slot) {
    if (!slot?.fact_id) return
    slotEditingId.value = String(slot.fact_id)
    slotEditDraft.value = String(slot.value || '')
  }

  function cancelSlotEdit() {
    slotEditingId.value = ''
    slotEditDraft.value = ''
  }

  const slotEvidence = ref(new Map())
  const evidenceConfirmingId = ref('')
  const evidenceDeletingId = ref('')
  let evidenceConfirmTimer = null
  // One generation per evidence batch: reset/reload bumps it so stale responses are dropped.
  let slotEvidenceGeneration = 0

  function evidenceToken(factId, refKey) {
    return `evi:${factId}:${refKey}`
  }

  /** Re-fetch evidence only for slots that were already expanded. */
  async function refreshSlotEvidenceIfLoaded(factId) {
    const key = String(factId)
    if (!slotEvidence.value.has(key)) return
    slotEvidenceGeneration += 1
    const next = new Map(slotEvidence.value)
    next.delete(key)
    slotEvidence.value = next
    await loadSlotEvidence(key)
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
    if (saved.id && String(saved.id) !== String(factId)) return
    profileSlots.value = profileSlots.value.map((slot) => {
      if (String(slot.fact_id) !== String(factId)) return slot
      const next = { ...slot }
      if (typeof saved.content === 'string' && saved.content) next.value = saved.content
      if (saved.status) next.status = saved.status
      if (typeof saved.confidence === 'number') {
        next.confidence = saved.confidence
        next.effective_confidence = saved.confidence
      }
      if (saved.updated_at) next.updated_at = saved.updated_at
      const evidenceCount = evidenceCountOf(saved)
      if (evidenceCount !== null) next.evidence_count = evidenceCount
      return next
    })
  }

  function mergeCrossSlotSuperseded(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return
    const superseded = new Set(ids.map(id => String(id)))
    profileSlots.value = profileSlots.value.map(slot =>
      (superseded.has(String(slot.fact_id)) && isActiveSlot(slot) ? { ...slot, status: 'outdated' } : slot))
  }

  async function applySlotPatch(factId, changes) {
    if (!factId) return false
    slotBusyId.value = String(factId)
    try {
      const res = await apiUpdateProfileSlot(factId, changes)
      if (!res.ok) {
        safeMessage(message, 'error', res.error || t('transport.profileItemUpdate'))
        return false
      }
      mergeSavedSlot(factId, res.slot)
      mergeCrossSlotSuperseded(res.slot?.cross_slot_superseded_ids)
      await refreshSlotEvidenceIfLoaded(factId)
      return true
    } finally {
      if (slotBusyId.value === String(factId)) slotBusyId.value = ''
    }
  }

  async function confirmSlotStatus(factId, status) {
    const done = await applySlotPatch(factId, { status })
    if (done) {
      resetConfirm()
      cancelSlotEdit()
      safeMessage(message, 'success', status === 'active'
        ? t('runtime.userSettings.restored') : t('runtime.userSettings.disabled'))
    }
    return done
  }

  async function saveSlotValue(factId) {
    if (!factId) return false
    const value = String(slotEditDraft.value || '').trim()
    if (!value) {
      safeMessage(message, 'error', t('runtime.userSettings.required'))
      return false
    }
    const done = await applySlotPatch(factId, { value })
    if (done) {
      cancelSlotEdit()
      safeMessage(message, 'success', t('runtime.userSettings.savedHistory'))
    }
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
    if (!factId) return false
    slotBusyId.value = String(factId)
    try {
      const res = await apiRestoreProfileSlotValue(factId, index)
      if (!res.ok) {
        safeMessage(message, 'error', res.error || t('transport.historyRestore'))
        return false
      }
      mergeSavedSlot(factId, res.slot)
      mergeCrossSlotSuperseded(res.slot?.cross_slot_superseded_ids)
      await refreshSlotEvidenceIfLoaded(factId)
      safeMessage(message, 'success', t('runtime.userSettings.restoreHistory'))
      return true
    } finally {
      if (slotBusyId.value === String(factId)) slotBusyId.value = ''
    }
  }

  // The modal is persistent: every reload drops transient evidence/edit state so
  // old `superseded:<index>` refs can never roll back the wrong value.
  function resetSlotTransientState() {
    slotEvidenceGeneration += 1
    slotEvidence.value = new Map()
    evidenceConfirmingId.value = ''
    evidenceDeletingId.value = ''
    slotEditingId.value = ''
    slotEditDraft.value = ''
    if (evidenceConfirmTimer) {
      clearTimeout(evidenceConfirmTimer)
      evidenceConfirmTimer = null
    }
  }

  async function loadSlotEvidence(factId) {
    if (!factId) return
    const key = String(factId)
    const current = slotEvidence.value.get(key)
    if (current && !current.error && (current.loading || current.items)) return
    const loading = new Map(slotEvidence.value)
    loading.set(key, { loading: true, items: [], error: '' })
    slotEvidence.value = loading
    const generation = slotEvidenceGeneration
    try {
      const res = await apiGetProfileSlotEvidence(factId)
      if (generation !== slotEvidenceGeneration) return
      if (!res.ok) {
        const failed = new Map(slotEvidence.value)
        failed.set(key, { loading: false, items: [], error: res.error || t('runtime.userSettings.evidenceLoad') })
        slotEvidence.value = failed
        return
      }
      const items = Array.isArray(res.evidence?.evidence) ? res.evidence.evidence : []
      const done = new Map(slotEvidence.value)
      done.set(key, { loading: false, items, error: '' })
      slotEvidence.value = done
    } catch (_) {
      if (generation !== slotEvidenceGeneration) return
      const failed = new Map(slotEvidence.value)
      failed.set(key, { loading: false, items: [], error: t('runtime.userSettings.evidenceLoad') })
      slotEvidence.value = failed
    }
  }

  function resetEvidenceConfirm() {
    evidenceConfirmingId.value = ''
    if (evidenceConfirmTimer) {
      clearTimeout(evidenceConfirmTimer)
      evidenceConfirmTimer = null
    }
  }

  function requestDeleteEvidence(factId, refKey) {
    const token = evidenceToken(factId, refKey)
    resetEvidenceConfirm()
    evidenceConfirmingId.value = token
    evidenceConfirmTimer = setTimeout(() => {
      if (evidenceConfirmingId.value === token) evidenceConfirmingId.value = ''
      evidenceConfirmTimer = null
    }, 5000)
  }

  async function confirmDeleteEvidence(factId, refKey) {
    if (!factId) return
    const token = evidenceToken(factId, refKey)
    evidenceDeletingId.value = token
    try {
      const res = await apiDeleteProfileSlotEvidence(factId, refKey)
      if (!res.ok) {
        safeMessage(message, 'error', res.error || t('transport.evidenceDelete'))
        return
      }
      // `superseded:<index>` refs shift after removal → re-fetch instead of filtering locally.
      await refreshSlotEvidenceIfLoaded(factId)
      const removed = res.removed || {}
      const count = typeof removed.evidence_count === 'number' ? removed.evidence_count : null
      if (count !== null) {
        profileSlots.value = profileSlots.value.map(slot =>
          (slot.fact_id === factId ? { ...slot, evidence_count: count } : slot))
      }
      safeMessage(message, 'success', t('runtime.userSettings.deleted'))
      evidenceConfirmingId.value = ''
    } finally {
      if (evidenceDeletingId.value === token) evidenceDeletingId.value = ''
    }
  }

  // ── Memory chunks: two-step delete ───────────────────────────────────────
  function resetConfirm() {
    confirmingId.value = ''
    resetEvidenceConfirm()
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
  async function loadProfile() {
    profileLoading.value = true
    profileError.value = ''
    resetSlotTransientState()
    resetConfirm()
    if (typeof onProfileReloaded === 'function') onProfileReloaded()
    try {
      const res = await apiGetProfile()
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
      profileLoading.value = false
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
    slotBusyId,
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
    evidenceDeletingId,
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
