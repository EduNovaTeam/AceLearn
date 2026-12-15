<!--
  「一键翻译」 floating button at the bottom-right of the file preview (icon only).
  Clicking it shows / hides the translation; resting the pointer on it for a
  moment opens a bubble with the options: show the original (two columns,
  original | translation), the source language and the target language. A
  courseware without enough extractable text cannot be translated: the button is
  greyed out and hovering it says so. With hover hints off, a separate button opens the options instead.
-->
<template>
  <div
    class="doc-translate-bubble"
    :class="{ 'is-active': enabled, 'is-busy': busy && enabled, 'is-disabled': available !== true }"
    data-preview-control
    data-testid="translate-control"
  >
    <span v-if="available === false" class="doc-translate-trigger" data-testid="translate-unavailable" :data-tooltip="t('translation.unavailable')">
      <n-button type="primary" :bordered="false" disabled class="doc-translate-button" data-testid="translate-toggle"
        :aria-label="t('translation.toggleOn')" :aria-description="t('translation.unavailable')">
        <template #icon><n-icon :component="LanguageOutline" /></template>
      </n-button>
    </span>
    <n-popover
      v-else
      :key="hoverHints"
      v-model:show="optionsOpen"
      :trigger="hoverHints ? 'hover' : 'click'"
      placement="top-end"
      :delay="OPTIONS_DELAY"
      :duration="160"
      :disabled="available !== true"
      :show-arrow="false"
    >
      <template #trigger>
        <span class="doc-translate-trigger" @keydown.esc="optionsOpen = false">
          <n-button
            type="primary"
            :bordered="false"
            class="doc-translate-button"
            data-testid="translate-toggle"
            :disabled="available !== true"
            :aria-pressed="enabled"
            :aria-label="enabled ? t('translation.toggleOff') : t('translation.toggleOn')"
            @click.stop="emit('toggle')"
          >
            <template #icon><n-icon :component="LanguageOutline" /></template>
          </n-button>
          <button v-if="!hoverHints && available" type="button" class="translate-menu"
            :aria-label="t('translation.options')" :aria-expanded="optionsOpen" data-testid="translate-menu">
            <n-icon :component="ChevronUpOutline" />
          </button>
        </span>
      </template>
      <div class="translate-options" data-testid="translate-options" @keydown.esc="optionsOpen = false">
        <div v-if="bindings.labels.translate" class="translate-option-row translate-shortcut">
          <span>{{ t(enabled ? 'translation.toggleOff' : 'translation.toggleOn') }}</span>
          <kbd class="shortcut-key">{{ bindings.labels.translate }}</kbd>
        </div>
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
import { computed, ref, watch } from 'vue'
import { NButton, NIcon, NPopover, NSelect, NSwitch } from 'naive-ui'
import { ChevronUpOutline, LanguageOutline } from '@vicons/ionicons5'
import { useAppSettings } from '@/composables/useAppSettings.js'
import { locale, t } from '@/i18n/Index.js'
import { bindings } from '@/composables/useShortcuts.js'
import {
  AUTO_SOURCE, BROWSER_TARGET, browserLanguage, languageName, TRANSLATION_LANGUAGES,
} from '@/lib/translation/languages.js'

/** The options bubble opens only after the pointer rests on the button for a moment. */
const OPTIONS_DELAY = 450
const { settings: appSettings } = useAppSettings()
const hoverHints = computed(() => appSettings.value?.hoverHints !== false)
const optionsOpen = ref(false)
watch(hoverHints, () => { optionsOpen.value = false })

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
.translate-shortcut { cursor: default; }
.translate-menu {
  position: absolute;
  right: calc(100% + 6px);
  display: grid;
  place-items: center;
  width: 28px;
  height: 100%;
  cursor: pointer;
  color: var(--nw-text-primary);
  background: var(--nw-glass-bg);
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  box-shadow: var(--nw-shadow-raised);
}
.translate-menu:is(:hover, :focus-visible) { border-color: var(--nw-border-hover); }
.translate-option-divider { height: 1px; margin: 2px 0; background: var(--nw-border-soft, var(--nw-border)); }
.translate-option-label { margin-top: 2px; font-size: calc(12px * var(--nw-ui-scale, 1)); color: var(--nw-text-secondary); }
</style>
