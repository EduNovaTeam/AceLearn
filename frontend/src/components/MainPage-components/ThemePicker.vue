<template>
  <div class="theme-picker" :class="{ 'is-compact': compact }">
    <div v-if="!compact" class="theme-picker-header">
      <div class="theme-picker-title">{{ t('settings.theme.title') }}</div>
      <div class="theme-picker-sub">
        {{ t('settings.theme.current') }}<span class="theme-picker-current">{{ currentLabel }}</span>
      </div>
    </div>
    <n-select
      class="theme-select"
      :value="activeKey"
      :options="selectOptions"
      :loading="!!savingKey"
      :disabled="!!savingKey"
      :consistent-menu-width="false"
      :render-label="renderOptionLabel"
      @update:value="onPick"
    />
  </div>
</template>

<script setup>
import { t } from '@/i18n/Index.js'

import { computed, h, ref } from 'vue'
import { NSelect, useMessage } from 'naive-ui'
import { listThemes } from '@/theme/ThemeRegistry.js'
import { applyTheme, useThemeRuntime } from '@/theme/ThemeRuntime.js'
import { saveAppSettings } from '@/composables/useAppSettings.js'

const props = defineProps({
  // When true the picker renders only the dropdown (no internal header /
  // "current: ..." line). The settings window provides its own label.
  compact: { type: Boolean, default: false },
})

const message = useMessage()
const THEME_LABEL_KEYS = {
  'rose-pine-dawn': 'settings.theme.names.rose-pine-dawn',
  'ayu-light': 'settings.theme.names.ayu-light',
  'ayu-mirage': 'settings.theme.names.ayu-mirage',
  'base16-ocean': 'settings.theme.names.base16-ocean',
  'claude-web-app-dark': 'settings.theme.names.claude-web-app-dark',
  'claude-web-app-light': 'settings.theme.names.claude-web-app-light',
  'everforest-dark': 'settings.theme.names.everforest-dark',
  'everforest-light': 'settings.theme.names.everforest-light',
  'monokai-pro': 'settings.theme.names.monokai-pro',
  'nord': 'settings.theme.names.nord',
  'rose-pine-moon': 'settings.theme.names.rose-pine-moon',
  'shadcn-zinc-dark': 'settings.theme.names.shadcn-zinc-dark',
  'shadcn-zinc-light': 'settings.theme.names.shadcn-zinc-light',
  'solarized-dark': 'settings.theme.names.solarized-dark',
  'solarized-light': 'settings.theme.names.solarized-light',
  'tomorrow-light': 'settings.theme.names.tomorrow-light',
  'tomorrow-night': 'settings.theme.names.tomorrow-night',
  'zenburn': 'settings.theme.names.zenburn',
}
function themeLabel(theme) {
  return THEME_LABEL_KEYS[theme.meta.key] ? t(THEME_LABEL_KEYS[theme.meta.key]) : theme.meta.label
}
const themes = listThemes()
const runtime = useThemeRuntime()
const savingKey = ref('')

const activeKey = computed(() => runtime.key)
const currentLabel = computed(() => {
  const found = themes.find((item) => item.meta.key === runtime.key)
  return found ? themeLabel(found) : runtime.key
})

const selectOptions = computed(() =>
  themes.map((item) => ({
    label: themeLabel(item),
    value: item.meta.key,
    scheme: item.meta.scheme,
    swatch: Array.isArray(item.meta.swatch) ? item.meta.swatch : [],
  })),
)

// Swatch convention: [bg, surface, primary, special, danger]. The picker
// shows 背景色 / 主要色 / 提示色 → indices 0, 2, 3.
function pickSwatchAccents(swatch) {
  const list = Array.isArray(swatch) ? swatch : []
  if (list.length === 0) return []
  if (list.length < 4) return list.slice(0, 3).filter(Boolean)
  return [list[0], list[2], list[3]].filter(Boolean)
}

function renderOptionLabel(option) {
  const accents = pickSwatchAccents(option.swatch)
  return h(
    'div',
    { class: 'theme-option-row' },
    [
      h(
        'span',
        { class: 'theme-option-swatch', 'data-scheme': option.scheme },
        accents.map((color) =>
          h('i', {
            class: 'theme-option-swatch-band',
            style: { background: color },
          }),
        ),
      ),
      h('span', { class: 'theme-option-name' }, option.label),
    ],
  )
}

async function onPick(key) {
  if (!key || savingKey.value || key === runtime.key) return

  const previousKey = runtime.key
  // Apply locally first for instant feedback; roll back when the server
  // refuses the change so the UI never lies about the persisted state.
  applyTheme(key)
  savingKey.value = key
  try {
    const res = await saveAppSettings({ theme: key })
    if (!res.ok) {
      applyTheme(previousKey)
      message.error(res.error || t('settings.theme.saveFailed'))
    }
  } catch (_) {
    applyTheme(previousKey)
    message.error(t('settings.theme.saveFailed'))
  } finally {
    savingKey.value = ''
  }
}
</script>

<style scoped>
.theme-picker {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.theme-picker.is-compact {
  gap: 0;
}
.theme-picker-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.theme-picker-title {
  font-size: calc(14px * var(--nw-ui-scale, 1));
  font-weight: 600;
  color: var(--nw-text-primary);
}
.theme-picker-sub {
  font-size: calc(12.5px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary);
}
.theme-picker-current {
  color: var(--nw-primary);
  font-weight: 600;
}

.theme-select {
  width: 100%;
  max-width: 240px;
}
.theme-picker.is-compact .theme-select {
  margin-left: auto;
}
</style>

<style>
/* Unscoped so render-label can target option markup teleported into
   <Naive's select menu> (outside this component's scoped boundary). */
.theme-option-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
}
.theme-option-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.theme-option-swatch {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: stretch;
  width: 16px;
  height: 16px;
  border-radius: 3px;
  border: 1px solid var(--nw-border, rgba(0, 0, 0, 0.12));
  overflow: hidden;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
}
.theme-option-swatch-band {
  display: block;
  flex: 1 1 0;
  height: 100%;
}
</style>
