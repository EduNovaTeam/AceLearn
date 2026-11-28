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
          <div class="setting-row model-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.model.baseUrl') }}</div>
              <div class="setting-sub">{{ t('settings.model.baseUrlHelp') }}</div>
            </div>
            <NInput
              class="model-input"
              :value="form.baseUrl"
              placeholder="https://api.example.com/v1"
              :disabled="saving"
              @update:value="(v) => { form.baseUrl = v }"
              @blur="saveModelField('baseUrl', form.baseUrl.trim())"
              @keyup.enter="saveModelField('baseUrl', form.baseUrl.trim())"
            />
          </div>

          <div class="setting-row model-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.model.apiKey') }}</div>
              <div class="setting-sub">{{ t('settings.model.apiKeyHelp') }}</div>
            </div>
            <div class="model-input key-control">
              <NInput
                type="password"
                show-password-on="click"
                :value="apiKeyDraft"
                :placeholder="apiKeySet ? t('settings.model.keyReplace') : t('settings.model.keyPlaceholder')"
                :disabled="saving"
                data-testid="settings-api-key"
                @update:value="(v) => { apiKeyDraft = v }"
                @blur="saveApiKey"
                @keyup.enter="saveApiKey"
              />
              <span v-if="apiKeySet" class="key-state">{{ t('settings.model.keySet') }}</span>
              <button
                v-if="apiKeySet"
                class="key-clear"
                type="button"
                :disabled="saving"
                data-testid="settings-api-key-clear"
                @click="clearApiKey"
              >
                {{ t('settings.model.clearKey') }}
              </button>
            </div>
          </div>

          <div class="setting-row model-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.model.model') }}</div>
              <div class="setting-sub">{{ t('settings.model.modelHelp') }}</div>
            </div>
            <NInput
              class="model-input"
              :value="form.model"
              :placeholder="t('settings.model.modelPlaceholder')"
              :disabled="saving"
              data-testid="settings-model-id"
              @update:value="(v) => { form.model = v }"
              @blur="saveModelField('model', form.model.trim())"
              @keyup.enter="saveModelField('model', form.model.trim())"
            />
          </div>

          <div class="setting-row model-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.model.contextWindow') }}</div>
              <div class="setting-sub">{{ t('settings.model.contextWindowHelp') }}</div>
            </div>
            <NInputNumber
              class="model-number"
              :value="form.contextWindowTokens"
              :min="8192"
              :max="2000000"
              :step="1024"
              :disabled="saving"
              @update:value="(v) => { form.contextWindowTokens = v }"
              @blur="saveContextWindow"
            />
          </div>

          <div class="setting-row model-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.model.reasoning') }}</div>
              <div class="setting-sub">{{ t('settings.model.reasoningHelp') }}</div>
            </div>
            <NSelect
              class="model-select"
              :value="form.reasoningEffort"
              :options="reasoningOptions"
              :disabled="saving"
              :aria-label="t('settings.model.reasoning')"
              @update:value="saveReasoning"
            />
          </div>

          <div class="settings-subheader">
            <div class="setting-title">{{ t('settings.model.features') }}</div>
            <div class="setting-sub">{{ t('settings.model.featuresHelp') }}</div>
          </div>
          <div v-for="feature in featureFields" :key="feature.key" class="setting-row model-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ feature.label }}</div>
            </div>
            <NInput
              class="model-input"
              :value="form.features[feature.key]"
              :placeholder="t('settings.model.defaultModel')"
              :disabled="saving"
              :data-testid="`settings-feature-${feature.key}`"
              @update:value="(v) => { form.features[feature.key] = v }"
              @blur="saveFeature(feature.key, form.features[feature.key].trim())"
              @keyup.enter="saveFeature(feature.key, form.features[feature.key].trim())"
            />
          </div>

          <div class="settings-subheader">
            <div class="setting-title">{{ t('settings.model.capabilities') }}</div>
            <div class="setting-sub">{{ t('settings.model.capabilitiesHelp') }}</div>
          </div>
          <div v-for="capability in capabilityFields" :key="capability.key" class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ capability.label }}</div>
              <div class="setting-sub">{{ capability.help }}</div>
            </div>
            <NSwitch
              :value="capabilityValue(capability.key)"
              :disabled="saving"
              :data-testid="`settings-capability-${capability.key}`"
              @update:value="(v) => saveCapability(capability.key, v)"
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
import { NIcon, NInput, NInputNumber, NSelect, NSwitch, useMessage } from 'naive-ui'
import { CubeOutline, OptionsOutline, SparklesOutline } from '@vicons/ionicons5'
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

const capabilityFields = computed(() => [
  { key: 'imageInput', label: t('settings.model.imageInput'), help: t('settings.model.imageInputHelp') },
  { key: 'toolCalls', label: t('settings.model.toolCalls'), help: t('settings.model.toolCallsHelp') },
  { key: 'contextCompaction', label: t('settings.model.contextCompaction'), help: t('settings.model.contextCompactionHelp') },
])

// ── Model form (drafts mirrored from the stored settings) ──────────────────
const DEFAULT_CONTEXT_WINDOW = 131072
const form = reactive({
  baseUrl: '',
  model: '',
  contextWindowTokens: DEFAULT_CONTEXT_WINDOW,
  reasoningEffort: 'none',
  features: { explain: '', question: '', compaction: '' },
})
const apiKeyDraft = ref('')

function syncForm(value) {
  const model = value?.model
  if (!model) return
  form.baseUrl = model.baseUrl || ''
  form.model = model.model || ''
  form.contextWindowTokens = Number(model.contextWindowTokens) || DEFAULT_CONTEXT_WINDOW
  form.reasoningEffort = model.reasoningEffort || 'none'
  form.features.explain = model.features?.explain || ''
  form.features.question = model.features?.question || ''
  form.features.compaction = model.features?.compaction || ''
}
watch(settings, syncForm, { immediate: true, deep: true })

const apiKeySet = computed(() => Boolean(settings.value?.model?.apiKeySet))

function capabilityValue(key) {
  return Boolean(settings.value?.capabilities?.[key])
}

async function patch(payload) {
  if (saving.value) return null
  saving.value = true
  try {
    const result = await saveAppSettings(payload)
    if (!result.ok) {
      message.error(result.error || t('settings.model.saveFailed'))
      return null
    }
    return result
  } finally {
    saving.value = false
  }
}

async function saveLanguage(value) {
  if (!value || value === settings.value?.language) return
  await patch({ language: value })
}

function saveModelField(key, value) {
  if (value === (settings.value?.model?.[key] || '')) return
  void patch({ model: { [key]: value } })
}

async function saveApiKey() {
  const key = apiKeyDraft.value.trim()
  if (!key) return
  const result = await patch({ model: { apiKey: key } })
  if (result) apiKeyDraft.value = ''
}

async function clearApiKey() {
  const result = await patch({ model: { apiKey: '' } })
  if (result) apiKeyDraft.value = ''
}

function saveContextWindow() {
  const value = Number(form.contextWindowTokens)
  if (!Number.isFinite(value) || value < 8192 || value > 2000000) {
    message.error(t('settings.model.contextWindowInvalid'))
    return
  }
  if (value === Number(settings.value?.model?.contextWindowTokens)) return
  void patch({ model: { contextWindowTokens: value } })
}

function saveReasoning(value) {
  if (!value || value === settings.value?.model?.reasoningEffort) return
  void patch({ model: { reasoningEffort: value } })
}

function saveFeature(key, value) {
  if (value === (settings.value?.model?.features?.[key] || '')) return
  void patch({ model: { features: { [key]: value } } })
}

function saveCapability(key, value) {
  if (Boolean(value) === capabilityValue(key)) return
  void patch({ capabilities: { [key]: Boolean(value) } })
}

watch(
  () => props.show,
  (open) => {
    if (open) activeTab.value = 'general'
  },
  { immediate: true },
)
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

/* ── Model tab ───────────────────────────────────────────────────────── */
.model-panel {
  padding-bottom: 8px;
}
.model-row {
  align-items: center;
}
.model-input {
  flex: 0 0 300px;
  width: 300px;
  max-width: 56%;
}
.model-number {
  width: 150px;
  flex: 0 0 auto;
}
.model-select {
  width: 150px;
  flex: 0 0 auto;
}
.key-control {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
}
.key-state {
  flex: 0 0 auto;
  border-radius: 999px;
  padding: 2px 9px;
  background: var(--nw-primary-container, rgba(47, 107, 255, 0.12));
  color: var(--nw-primary, #2f6bff);
  font-size: 12px;
  white-space: nowrap;
}
.key-clear {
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
.key-clear:hover {
  color: var(--nw-primary, #2f6bff);
  border-color: var(--nw-primary, #2f6bff);
}
.key-clear:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.settings-subheader {
  padding: 16px 22px 8px;
  border-bottom: 1px solid var(--nw-border-soft, #eef0f3);
}
</style>
