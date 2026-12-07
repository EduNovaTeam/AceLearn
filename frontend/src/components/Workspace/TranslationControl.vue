<!--
  「一键翻译」 floating button at the bottom-right of the file preview (icon only).
  Clicking it shows / hides the translation; resting the pointer on it for a
  moment opens a bubble with the options: show the original (two columns,
  original | translation), the source language and the target language. A
  courseware without enough extractable text cannot be translated: the button is
  greyed out and hovering it says so.
-->
<template>
  <div
    class="doc-translate-bubble glass-surface"
    :class="{ 'is-active': enabled, 'is-busy': busy && enabled, 'is-disabled': available !== true }"
    data-preview-control
    data-testid="translate-control"
  >
    <n-tooltip v-if="available === false" placement="top-end">
      <template #trigger>
        <span class="doc-translate-trigger" data-testid="translate-unavailable">
          <n-button circle type="primary" :bordered="false" disabled class="doc-translate-button" data-testid="translate-toggle" :aria-label="t('translation.toggleOn')">
            <template #icon><n-icon :component="LanguageOutline" /></template>
          </n-button>
        </span>
      </template>
      {{ t('translation.unavailable') }}
    </n-tooltip>
    <n-popover
      v-else
      trigger="hover"
      placement="top-end"
      :delay="OPTIONS_DELAY"
      :duration="160"
      :disabled="available !== true"
      :show-arrow="false"
    >
      <template #trigger>
        <n-button
          circle
          type="primary"
          :bordered="false"
          class="doc-translate-button"
          data-testid="translate-toggle"
          :disabled="available !== true"
          :aria-pressed="enabled"
          :aria-label="enabled ? t('translation.toggleOff') : t('translation.toggleOn')"
          @click="emit('toggle')"
        >
          <template #icon><n-icon :component="LanguageOutline" /></template>
        </n-button>
      </template>
      <div class="translate-options" data-testid="translate-options">
        <label class="translate-option-row">
          <span>{{ t('translation.showOriginal') }}</span>
          <n-switch
            size="small"
            data-testid="translate-show-original"
            :value="settings.showOriginal"
            @update:value="(value) => emit('change', { showOriginal: value })"
          />
        </label>
        <div class="translate-option-divider" />
        <div class="translate-option-label">{{ t('translation.sourceLanguage') }}</div>
        <n-select
          size="small"
          data-testid="translate-source"
          :to="false"
          :value="settings.sourceLanguage"
          :options="sourceOptions"
          :consistent-menu-width="false"
          @update:value="(value) => emit('change', { sourceLanguage: value })"
        />
        <div class="translate-option-label">{{ t('translation.targetLanguage') }}</div>
        <n-select
          size="small"
          data-testid="translate-target"
          :to="false"
          :value="settings.targetLanguage"
          :options="targetOptions"
          :consistent-menu-width="false"
          @update:value="(value) => emit('change', { targetLanguage: value })"
        />
      </div>
    </n-popover>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { NButton, NIcon, NPopover, NSelect, NSwitch, NTooltip } from 'naive-ui'
import { LanguageOutline } from '@vicons/ionicons5'
import { locale, t } from '@/i18n/Index.js'
import {
  AUTO_SOURCE, BROWSER_TARGET, browserLanguage, languageName, TRANSLATION_LANGUAGES,
} from '@/lib/translation/languages.js'

/** The options bubble opens only after the pointer rests on the button for a moment. */
const OPTIONS_DELAY = 450

defineProps({
  /** null while the courseware is being checked, false when it has no translatable text. */
  available: { type: Boolean, default: null },
  enabled: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  /** { showOriginal, sourceLanguage, targetLanguage }（lib/translation/languages.js） */
  settings: { type: Object, required: true },
})
const emit = defineEmits(['toggle', 'change'])

const languages = computed(() => TRANSLATION_LANGUAGES.map(code => ({ value: code, label: languageName(code, locale.value) })))
const sourceOptions = computed(() => [{ value: AUTO_SOURCE, label: t('translation.autoDetect') }, ...languages.value])
const targetOptions = computed(() => [
  { value: BROWSER_TARGET, label: t('translation.browserLanguage', { language: languageName(browserLanguage(), locale.value) }) },
  ...languages.value,
])
</script>

<style scoped>
.translate-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 220px;
  padding: 4px 2px;
  font-size: 13px;
  color: var(--nw-text-primary);
}
.translate-option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 30px;
  cursor: pointer;
}
.translate-option-divider { height: 1px; margin: 2px 0; background: var(--nw-border-soft, var(--nw-border)); }
.translate-option-label { margin-top: 2px; font-size: 12px; color: var(--nw-text-secondary); }
</style>
