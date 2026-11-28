<template>
  <AppModal
    :show="show"
    :title="t('settings.title')"
    width="min(760px, 94vw)"
    max-height="82vh"
    body-padding="0"
    @update:show="(v) => emit('update:show', v)"
    @close="emit('close')"
  >
    <div class="settings-shell">
      <aside class="settings-tags">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          class="settings-tag"
          :class="{ active: activeTab === tab.key }"
          type="button"
          @click="activeTab = tab.key"
        >
          <n-icon :size="16" :component="tab.icon" />
          {{ tab.label }}
        </button>
      </aside>

      <section class="settings-detail">
        <div v-if="!settings" class="state-row" role="status">
          {{ loadError ? t('settings.loadFailed') : t('common.loading') }}
        </div>

        <div v-else-if="activeTab === 'general'" class="settings-panel">
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('common.language') }}</div>
              <div class="setting-sub">{{ t('settings.language.help') }}</div>
            </div>
            <NSelect
              class="language-select"
              :value="settings.language"
              :options="languageOptions"
              :loading="saving"
              :aria-label="t('common.language')"
              @update:value="saveLanguage"
            />
          </div>
        </div>

        <div v-else-if="activeTab === 'personalization'" class="settings-panel">
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.theme.title') }}</div>
              <div class="setting-sub">{{ t('settings.theme.help') }}</div>
            </div>
            <ThemePicker compact />
          </div>
        </div>

        <div v-else-if="activeTab === 'model'" class="settings-panel model-panel">
          <div
            v-for="row in rows"
            :key="row.id"
            class="model-card"
            :data-testid="`settings-model-${row.id}`"
          >
            <div class="model-card-head">
              <div class="model-card-title">
                <span class="setting-title">{{ rowLabel(row) }}</span>
              </div>
              <button
                v-if="row.id !== 'default'"
                type="button"
                class="model-delete"
                :class="{ 'is-confirming': confirmDeleteId === row.id }"
                :data-testid="`settings-remove-${row.id}`"
                @click="removeModel(row)"
              >
                {{ confirmDeleteId === row.id ? t('settings.model.confirmDelete') : t('settings.model.deleteModel') }}
              </button>
            </div>

            <div class="model-fields">
              <div v-if="row.id !== 'default'" class="field">
                <span class="field-label">{{ t('settings.model.name') }}</span>
                <NInput
                  :value="row.name"
                  :placeholder="t('settings.model.namePlaceholder')"
                  :data-testid="`settings-name-${row.id}`"
                  @update:value="(value) => { row.name = value }"
                  @blur="saveModels"
                  @keyup.enter="saveModels"
                />
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.baseUrl') }}</span>
                <NInput
                  :value="row.baseUrl"
                  placeholder="https://api.example.com/v1"
                  :data-testid="`settings-base-url-${row.id}`"
                  @update:value="(value) => { row.baseUrl = value }"
                  @blur="saveModels"
                  @keyup.enter="saveModels"
                />
                <span class="field-hint">{{ t('settings.model.baseUrlHelp') }}</span>
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.apiKey') }}</span>
                <div class="key-field">
                  <NInput
                    :type="keyVisible(row.id) ? 'text' : 'password'"
                    :value="row.apiKey"
                    :placeholder="t('settings.model.keyPlaceholder')"
                    autocomplete="off"
                    :data-testid="`settings-api-key-${row.id}`"
                    @update:value="(value) => { row.apiKey = value }"
                    @blur="saveModels"
                    @keyup.enter="saveModels"
                  />
                  <button
                    type="button"
                    class="key-toggle"
                    :aria-label="keyVisible(row.id) ? t('settings.model.hideKey') : t('settings.model.showKey')"
                    :data-testid="`settings-api-key-reveal-${row.id}`"
                    @click="toggleKey(row.id)"
                  >
                    <n-icon :size="16" :component="keyVisible(row.id) ? EyeOffOutline : EyeOutline" />
                  </button>
                </div>
                <span class="field-hint">{{ t('settings.model.apiKeyHelp') }}</span>
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.model') }}</span>
                <NInput
                  :value="row.model"
                  :placeholder="t('settings.model.modelPlaceholder')"
                  :data-testid="`settings-model-id-${row.id}`"
                  @update:value="(value) => { row.model = value }"
                  @blur="saveModels"
                  @keyup.enter="saveModels"
                />
                <span class="field-hint">{{ t('settings.model.modelHelp') }}</span>
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.contextWindow') }}</span>
                <NInputNumber
                  class="model-number"
                  :value="row.contextWindowTokens"
                  :min="8192"
                  :max="2000000"
                  :step="1024"
                  :data-testid="`settings-context-window-${row.id}`"
                  @update:value="(value) => { row.contextWindowTokens = value }"
                  @blur="() => saveContextWindow(row)"
                />
                <span class="field-hint">{{ t('settings.model.contextWindowHelp') }}</span>
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.reasoning') }}</span>
                <NSelect
                  :value="row.reasoningEffort"
                  :options="reasoningOptions"
                  :aria-label="t('settings.model.reasoning')"
                  :data-testid="`settings-reasoning-${row.id}`"
                  @update:value="(value) => { row.reasoningEffort = value; saveModels() }"
                />
                <span class="field-hint">{{ t('settings.model.reasoningHelp') }}</span>
              </div>
            </div>

            <div class="model-capabilities">
              <div class="model-switch">
                <div class="setting-row-text">
                  <div class="setting-title">{{ t('settings.model.imageInput') }}</div>
                  <div class="setting-sub">{{ t('settings.model.imageInputHelp') }}</div>
                </div>
                <NSwitch
                  :value="row.imageInput"
                  :data-testid="`settings-image-${row.id}`"
                  @update:value="(value) => { row.imageInput = value; saveModels() }"
                />
              </div>
              <div class="model-switch">
                <div class="setting-row-text">
                  <div class="setting-title">{{ t('settings.model.toolCalls') }}</div>
                  <div class="setting-sub">{{ t('settings.model.toolCallsHelp') }}</div>
                </div>
                <NSwitch
                  :value="row.toolCalls"
                  :data-testid="`settings-tools-${row.id}`"
                  @update:value="(value) => { row.toolCalls = value; saveModels() }"
                />
              </div>
            </div>
          </div>

          <div class="model-add-row">
            <n-button
              secondary
              size="small"
              :loading="saving"
              data-testid="settings-add-model"
              @click="addModel"
            >
              <template #icon><n-icon :component="AddOutline" /></template>
              {{ t('settings.model.addModel') }}
            </n-button>
          </div>

          <div class="settings-subheader">
            <div class="setting-title">{{ t('settings.model.features') }}</div>
            <div class="setting-sub">{{ t('settings.model.featuresHelp') }}</div>
          </div>
          <div v-for="feature in featureFields" :key="feature.key" class="setting-row model-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ feature.label }}</div>
            </div>
            <NSelect
              class="model-select"
              :value="features[feature.key]"
              :options="modelOptions"
              :loading="saving"
              :aria-label="feature.label"
              :data-testid="`settings-feature-${feature.key}`"
              @update:value="(value) => saveFeature(feature.key, value)"
            />
          </div>

          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.model.contextCompaction') }}</div>
              <div class="setting-sub">{{ t('settings.model.contextCompactionHelp') }}</div>
            </div>
            <NSwitch
              :value="compactionEnabled"
              :loading="saving"
              data-testid="settings-capability-contextCompaction"
              @update:value="saveCompaction"
            />
          </div>
        </div>
      </section>
    </div>
  </AppModal>
</template>

<script setup>
import { t } from '@/i18n/Index.js'
import { computed, reactive, ref, watch } from 'vue'
import { NButton, NIcon, NInput, NInputNumber, NSelect, NSwitch, useMessage } from 'naive-ui'
import {
  AddOutline, CubeOutline, EyeOffOutline, EyeOutline, OptionsOutline, SparklesOutline,
} from '@vicons/ionicons5'
import AppModal from '@/components/AppModal.vue'
import ThemePicker from '@/components/MainPage-components/ThemePicker.vue'
import { saveAppSettings, useAppSettings } from '@/composables/useAppSettings.js'

const props = defineProps({
  show: { type: Boolean, default: false },
})
const emit = defineEmits(['update:show', 'close'])
const message = useMessage()

const { settings, loadError } = useAppSettings()
const activeTab = ref('general')
const saving = ref(false)

const tabs = computed(() => [
  { label: t('settings.tabs.general'), key: 'general', icon: OptionsOutline },
  { label: t('settings.tabs.personalization'), key: 'personalization', icon: SparklesOutline },
  { label: t('settings.tabs.model'), key: 'model', icon: CubeOutline },
])

const languageOptions = computed(() => [
  { value: 'auto', label: t('settings.language.auto') },
  { value: 'zh-CN', label: t('settings.language.chinese') },
  { value: 'en', label: t('settings.language.english') },
])

const reasoningOptions = computed(() => [
  { value: 'none', label: t('settings.model.reasoning.none') },
  { value: 'low', label: t('settings.model.reasoning.low') },
  { value: 'medium', label: t('settings.model.reasoning.medium') },
  { value: 'high', label: t('settings.model.reasoning.high') },
])

const featureFields = computed(() => [
  { key: 'explain', label: t('settings.model.featureExplain') },
  { key: 'question', label: t('settings.model.featureQuestion') },
  { key: 'compaction', label: t('settings.model.featureCompaction') },
])

// ── Model rows (local drafts; the whole list is PUT on blur/change) ───────
const DEFAULT_CONTEXT_WINDOW = 131072
const rows = ref([])
const features = reactive({ explain: 'default', question: 'default', compaction: 'default' })
const revealedKeys = ref(new Set())
const confirmDeleteId = ref('')
let rowsSynced = false

function newRow(overrides = {}) {
  return {
    id: crypto.randomUUID(),
    name: '',
    baseUrl: '',
    apiKey: '',
    model: '',
    contextWindowTokens: DEFAULT_CONTEXT_WINDOW,
    reasoningEffort: 'none',
    imageInput: true,
    toolCalls: true,
    ...overrides,
  }
}

function normalizeRow(value, index) {
  return {
    id: value?.id === 'default' || index === 0 ? 'default' : String(value?.id ?? '') || crypto.randomUUID(),
    name: String(value?.name ?? ''),
    baseUrl: String(value?.baseUrl ?? ''),
    apiKey: String(value?.apiKey ?? ''),
    model: String(value?.model ?? ''),
    contextWindowTokens: Number.isInteger(value?.contextWindowTokens) ? value.contextWindowTokens : DEFAULT_CONTEXT_WINDOW,
    reasoningEffort: value?.reasoningEffort || 'none',
    imageInput: value?.imageInput !== false,
    toolCalls: value?.toolCalls !== false,
  }
}

function syncRows(value) {
  if (!value) return
  const models = Array.isArray(value.models) && value.models.length ? value.models : [newRow({ id: 'default' })]
  rows.value = models.map((row, index) => normalizeRow(row, index))
  for (const key of ['explain', 'question', 'compaction']) {
    features[key] = value.features?.[key] || 'default'
  }
  rowsSynced = true
}

watch(settings, (value) => {
  if (props.show && !rowsSynced) syncRows(value)
}, { immediate: true })

watch(() => props.show, (open) => {
  confirmDeleteId.value = ''
  revealedKeys.value = new Set()
  if (open) {
    rowsSynced = false
    syncRows(settings.value)
  } else {
    rowsSynced = false
  }
})

const compactionEnabled = computed(() => settings.value?.capabilities?.contextCompaction !== false)

const modelOptions = computed(() => rows.value.map(row => ({ value: row.id, label: rowLabel(row) })))

function rowLabel(row) {
  const name = String(row.name || '').trim()
  if (name) return name
  if (row.id === 'default') return t('settings.model.defaultName')
  return String(row.model || '').trim() || t('settings.model.unnamed')
}

function serializeRows() {
  return rows.value.map(row => ({
    id: row.id,
    name: String(row.name || ''),
    baseUrl: String(row.baseUrl || ''),
    apiKey: String(row.apiKey || ''),
    model: String(row.model || ''),
    contextWindowTokens: Number(row.contextWindowTokens) || DEFAULT_CONTEXT_WINDOW,
    reasoningEffort: row.reasoningEffort || 'none',
    imageInput: Boolean(row.imageInput),
    toolCalls: Boolean(row.toolCalls),
  }))
}

// One write at a time: PUT /api/settings replaces the whole list, so conflicting
// in-flight patches must not race.
let writeQueue = Promise.resolve()
function patch(payload) {
  const run = writeQueue.then(async () => {
    saving.value = true
    try {
      const result = await saveAppSettings(payload)
      if (!result.ok) message.error(result.error || t('settings.model.saveFailed'))
      return result
    } finally {
      saving.value = false
    }
  })
  writeQueue = run.then(() => undefined, () => undefined)
  return run
}

async function saveLanguage(value) {
  if (!value || value === settings.value?.language) return
  await patch({ language: value })
}

async function saveModels() {
  const result = await patch({ models: serializeRows() })
  if (!result.ok) return
  // Removing a row makes the server fall back any feature that referenced it.
  const stored = result.settings?.features
  for (const key of ['explain', 'question', 'compaction']) {
    if (!rows.value.some(row => row.id === features[key])) features[key] = stored?.[key] || 'default'
  }
}

function saveContextWindow(row) {
  const value = Number(row.contextWindowTokens)
  if (!Number.isInteger(value) || value < 8192 || value > 2000000) {
    message.error(t('settings.model.contextWindowInvalid'))
    row.contextWindowTokens = DEFAULT_CONTEXT_WINDOW
  }
  void saveModels()
}

function addModel() {
  if (rows.value.length >= 20) {
    message.error(t('settings.model.maxModels'))
    return
  }
  rows.value = [...rows.value, newRow()]
  void saveModels()
}

function removeModel(row) {
  if (row.id === 'default' || saving.value) return
  if (confirmDeleteId.value !== row.id) {
    confirmDeleteId.value = row.id
    return
  }
  confirmDeleteId.value = ''
  rows.value = rows.value.filter(item => item.id !== row.id)
  void saveModels()
}

function keyVisible(id) {
  return revealedKeys.value.has(id)
}

function toggleKey(id) {
  const next = new Set(revealedKeys.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  revealedKeys.value = next
}

async function saveFeature(key, value) {
  if (!value) return
  const stored = settings.value?.features?.[key] || 'default'
  features[key] = value
  if (value === stored) return
  const result = await patch({ features: { [key]: value } })
  if (!result.ok) features[key] = stored
}

async function saveCompaction(value) {
  const stored = compactionEnabled.value
  if (Boolean(value) === stored) return
  await patch({ capabilities: { contextCompaction: Boolean(value) } })
}
</script>

<style scoped>
.settings-shell {
  display: grid;
  grid-template-columns: 168px minmax(0, 1fr);
  height: calc(max(430px, min(640px, 82vh) - 57px));
  min-height: 430px;
}
.settings-tags {
  border-right: 1px solid var(--nw-border-soft, #eef0f3);
  padding: 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--nw-bg-alt, rgba(246, 247, 249, 0.72));
}
.settings-tag {
  height: 36px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: none;
  border-radius: 8px;
  padding: 0 12px;
  background: transparent;
  color: var(--nw-text-secondary, #5a6470);
  cursor: pointer;
  text-align: left;
  font-size: 14px;
}
.settings-tag:hover {
  background: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06));
  color: var(--nw-text-primary, #1f2329);
}
.settings-tag.active {
  background: var(--nw-glass-active-bg, rgba(47, 107, 255, 0.12));
  color: var(--nw-primary, #2f6bff);
  font-weight: 600;
}
.settings-detail {
  min-width: 0;
  height: 100%;
  overflow: auto;
  padding: 12px 0;
}
.settings-panel {
  display: flex;
  flex-direction: column;
}
.setting-row {
  min-height: 66px;
  padding: 12px 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  border-bottom: 1px solid var(--nw-border-soft, #eef0f3);
}
.setting-row:last-child {
  border-bottom: none;
}
.setting-row-text {
  min-width: 0;
}
.setting-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--nw-text-primary, #1f2329);
}
.setting-sub {
  margin-top: 4px;
  font-size: 12.5px;
  color: var(--nw-text-tertiary, #8a94a6);
  line-height: 1.5;
}
.language-select {
  width: 180px;
  max-width: 54%;
  flex-shrink: 0;
}
.state-row {
  min-height: 320px;
  display: grid;
  place-content: center;
  padding: 24px;
  color: var(--nw-text-tertiary, #8a94a6);
  font-size: 13px;
}

/* ── Model rows ──────────────────────────────────────────────────────── */
.model-panel {
  padding: 12px 14px 18px;
  gap: 12px;
}
.model-card {
  border: 1px solid var(--nw-border-soft, #eef0f3);
  border-radius: 12px;
  padding: 12px 14px 10px;
  background: var(--nw-bg-base, #fff);
}
.model-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}
.model-card-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.model-card-title .setting-title {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.model-delete {
  flex: 0 0 auto;
  border: 1px solid var(--nw-border, #e5e7eb);
  border-radius: 6px;
  padding: 3px 9px;
  background: transparent;
  color: var(--nw-text-secondary, #5a6470);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.model-delete:hover {
  border-color: var(--nw-danger, #dc2626);
  color: var(--nw-danger, #dc2626);
}
.model-delete.is-confirming {
  border-color: var(--nw-danger, #dc2626);
  background: var(--nw-danger, #dc2626);
  color: var(--nw-primary-fg, #fff);
}
.model-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--nw-text-secondary, #5a6470);
}
.field-hint {
  font-size: 11.5px;
  color: var(--nw-text-tertiary, #8a94a6);
  line-height: 1.45;
}
.model-number { width: 100%; }
.key-field {
  display: flex;
  align-items: center;
  gap: 6px;
}
.key-toggle {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--nw-border, #e5e7eb);
  border-radius: 6px;
  background: transparent;
  color: var(--nw-text-secondary, #5a6470);
  cursor: pointer;
}
.key-toggle:hover {
  color: var(--nw-primary, #2f6bff);
  border-color: var(--nw-primary, #2f6bff);
}
.model-capabilities {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--nw-border-soft, #eef0f3);
}
.model-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.model-add-row {
  display: flex;
  justify-content: flex-start;
  padding: 0 2px;
}
.settings-subheader {
  padding: 8px 8px 6px;
  border-bottom: 1px solid var(--nw-border-soft, #eef0f3);
}
.model-row {
  padding-left: 8px;
  padding-right: 8px;
}
.model-select {
  width: 180px;
  flex: 0 0 auto;
}
@media (max-width: 640px) {
  .model-fields,
  .model-capabilities {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
