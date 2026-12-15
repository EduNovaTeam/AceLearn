<template>
  <n-config-provider :theme="naiveTheme" :theme-overrides="themeOverrides" :locale="naiveLocale" :date-locale="naiveDateLocale">
    <n-message-provider>
      <n-dialog-provider>
        <n-notification-provider>
          <router-view />
          <AppTooltip v-if="settings && settings.hoverHints !== false" />
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>

<script setup>
// Application shell: global Naive UI providers, plus the theme runtime that
// drives `themeOverrides` / `darkTheme` and the interface language.
import { computed, watch } from 'vue'
import { locale } from '@/i18n/Index.js'
import {
  NConfigProvider,
  NMessageProvider,
  NDialogProvider,
  NNotificationProvider,
  darkTheme,
  zhCN,
  enUS,
  dateZhCN,
  dateEnUS,
} from 'naive-ui'
import { useThemeRuntime } from '@/theme/ThemeRuntime.js'
import AppTooltip from '@/components/AppTooltip.vue'
import { useAppSettings } from '@/composables/useAppSettings.js'
import { UI_FONT_SIZE } from '../../src/lib/ui-font-size'

const { settings } = useAppSettings()

// Single reactive source of truth maintained by ThemeRuntime.applyTheme().
// When the user picks a new theme inside the settings window the runtime state
// updates, both `naiveTheme` and `themeOverrides` recompute, and Naive UI
// re-renders the whole tree against the new palette.
const theme = useThemeRuntime()
const naiveTheme = computed(() => (theme.scheme === 'dark' ? darkTheme : null))
// Scale interface type, not the window, icons, or the rendered courseware. The root also covers teleports.
const fontScale = computed(() => (settings.value?.uiFontSize ?? UI_FONT_SIZE.default) / UI_FONT_SIZE.default)
watch(fontScale, scale => document.documentElement.style.setProperty('--nw-ui-scale', String(scale)), { immediate: true })
const themeOverrides = computed(() => {
  const overrides = theme.overrides
  if (fontScale.value === 1) return overrides
  const size = px => `${px * fontScale.value}px`
  return {
    ...overrides,
    common: {
      ...overrides.common,
      fontSize: size(14), fontSizeMini: size(12), fontSizeTiny: size(12), fontSizeSmall: size(14),
      fontSizeMedium: size(14), fontSizeLarge: size(15), fontSizeHuge: size(16),
    },
  }
})
const naiveLocale = computed(() => locale.value === 'en' ? enUS : zhCN)
const naiveDateLocale = computed(() => locale.value === 'en' ? dateEnUS : dateZhCN)
</script>

<style>
html, body, #app {
  height: 100%;
  margin: 0;
  padding: 0;
  font-family: Lato, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;
}
body {
  font-size: calc(16px * var(--nw-ui-scale, 1));
  background: var(--nw-bg-base, #FFFFFF);
  color: var(--nw-text-primary, #1F2329);
}
*, *::before, *::after { box-sizing: border-box; }
/* Text selection everywhere uses the preview's colour (the theme accent at 34%), in every theme. */
::selection { background: color-mix(in srgb, var(--nw-primary, #2f6bff) 34%, transparent); }

/* ── Global scrollbar (modern, weakened) ──────────────────────────────
   Thin tracks, transparent gutter, low-contrast thumb that darkens on
   hover. Tokens live in DefaultTheme.js as --nw-scrollbar-thumb /
   --nw-scrollbar-thumb-hover. */
* {
  scrollbar-width: thin;
  scrollbar-color: var(--nw-scrollbar-thumb, rgba(15, 23, 42, 0.18)) transparent;
}
*::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
*::-webkit-scrollbar-track {
  background: transparent;
}
*::-webkit-scrollbar-thumb {
  background: var(--nw-scrollbar-thumb, rgba(15, 23, 42, 0.18));
  border-radius: 999px;
  background-clip: padding-box;
  border: 2px solid transparent;
  transition: background-color 150ms ease;
}
*::-webkit-scrollbar-thumb:hover {
  background: var(--nw-scrollbar-thumb-hover, rgba(15, 23, 42, 0.32));
}
*::-webkit-scrollbar-corner {
  background: transparent;
}

/* Search-modal hit highlight reused by HighlightMatch.js. Lives globally
   so v-html'd <mark class="search-hit"> applies even inside <Teleport>. */
mark.search-hit {
  background: var(--nw-search-highlight-bg, #FEF08A);
  color: var(--nw-search-highlight-fg, #1F2329);
  padding: 0 2px;
  border-radius: 3px;
}

/* Mask the viewport, not individual tabs or the fixed actions alongside it. */
.nw-tab-strip:is(.fade-start, .fade-end) {
  mask-image: linear-gradient(var(--tab-axis, to right), transparent, #000 var(--fade-start, 0px),
    #000 calc(100% - var(--fade-end, 0px)), transparent);
}
.nw-tab-strip[aria-orientation='vertical'] { --tab-axis: to bottom; }
.nw-tab-strip.fade-start { --fade-start: min(24px, 30%); }
.nw-tab-strip.fade-end { --fade-end: min(24px, 30%); }

/* Paint inside the hit box so hover, selection and drag never change tab geometry. */
.nw-tab {
  border-radius: var(--nw-radius);
  outline-offset: -1px;
  background: transparent;
  color: var(--nw-text-primary);
}
.nw-tab:where(:not(.disabled, [aria-disabled='true'])):hover {
  background: var(--nw-bg-hover);
  outline: 1px solid var(--nw-border-control);
}
.nw-tab:is(.active, .is-current) {
  background: var(--nw-bg-selected);
  outline: 1px solid var(--nw-border-selected);
  box-shadow: var(--nw-shadow-control);
}
.nw-tab:is(.active, .is-current):where(:not(.disabled, [aria-disabled='true']):hover) {
  background: var(--nw-bg-selected-hover);
}
.nw-tab:not(.disabled, [aria-disabled='true'], .dragging):active {
  background: var(--nw-bg-pressed);
  box-shadow: none;
}
.nw-tab:focus-visible,
.nw-tab:has(> :is([role="tab"], [role="menuitem"]):focus-visible),
.nw-tab.dragging {
  outline: 2px solid var(--nw-primary);
  outline-offset: -2px;
}
.nw-tab > :is([role="tab"], [role="menuitem"]):focus-visible { outline: none; }
.nw-tab.dragging, .nw-tab.dragging:hover {
  background: var(--nw-bg-elevated);
  box-shadow: var(--nw-shadow-raised);
}

/* The frame belongs to the outer field, not the borderless textarea inside it. */
.nw-field {
  background: var(--nw-bg-elevated);
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
}
.nw-field:hover { border-color: var(--nw-border-hover); }
.nw-field:focus-within {
  border-color: var(--nw-primary);
  box-shadow: var(--nw-focus-shadow);
}

:where(button, [role="menuitem"]):focus-visible {
  outline: 2px solid var(--nw-primary);
  outline-offset: -2px;
}
.n-button:focus-visible {
  outline: 2px solid var(--nw-primary);
  outline-offset: 1px;
}
.shortcut-key {
  display: inline-block;
  flex: none;
  white-space: nowrap;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: var(--nw-bg-base);
  color: var(--nw-text-secondary);
  padding: 1px 6px;
  font: 500 calc(12px * var(--nw-ui-scale, 1))/1.4 Lato, system-ui, sans-serif;
}

/* Shared frame for text hints and interactive translation options. Raw click menus own their frame. */
.n-popover.n-popover-shared:not(.n-popover--raw) {
  border: 1px solid var(--nw-border-control);
  max-width: min(320px, calc(100vw - 16px));
  overflow-wrap: anywhere;
  line-height: 1.5;
}
.n-popover.app-tooltip {
  white-space: pre-line;
  max-height: min(40vh, 320px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.n-popover.app-tooltip:not(.scrollable) { pointer-events: none; }

/* KaTeX fallback: keep malformed model output readable and neutral. */
.katex-error,
.katex-block.katex-error {
  display: inline-block;
  background: var(--nw-bg-info-panel, rgba(148, 163, 184, 0.12));
  color: var(--nw-text-secondary, #475569);
  border: 1px solid var(--nw-border, #e5e7eb);
  border-radius: 4px;
  padding: 0 6px;
  font-family: 'SFMono-Regular', Menlo, Consolas, monospace;
  font-size: 0.92em;
}
.katex-block.katex-error {
  display: block;
  padding: 6px 10px;
  margin: 0.6em 0;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
