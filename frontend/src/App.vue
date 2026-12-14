<template>
  <n-config-provider :theme="naiveTheme" :theme-overrides="themeOverrides" :locale="naiveLocale" :date-locale="naiveDateLocale">
    <n-message-provider>
      <n-dialog-provider>
        <n-notification-provider>
          <router-view />
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>

<script setup>
// Application shell: global Naive UI providers, plus the theme runtime that
// drives `themeOverrides` / `darkTheme` and the interface language.
import { computed } from 'vue'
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

// Single reactive source of truth maintained by ThemeRuntime.applyTheme().
// When the user picks a new theme inside the settings modal the runtime state
// updates, both `naiveTheme` and `themeOverrides` recompute, and Naive UI
// re-renders the whole tree against the new palette.
const theme = useThemeRuntime()
const naiveTheme = computed(() => (theme.scheme === 'dark' ? darkTheme : null))
const themeOverrides = computed(() => theme.overrides)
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

/* ── Glass-surface hover defaults ────────────────────────────────────
   Containers that use the frosted-glass tokens (`--nw-glass-*`) tag
   themselves with `class="glass-surface"`; interactive descendants get a
   translucent hover overlay. Scoped component rules use the same tokens. */
.glass-surface :is(button, a, [role="button"], .row, .tab, .step-chip):hover {
  background-color: var(--nw-glass-hover-bg, rgba(15, 23, 42, 0.06));
}
.glass-surface :is(.row.active, .tab.active, .is-selected) {
  background-color: var(--nw-glass-active-bg, rgba(47, 107, 255, 0.12));
  color: var(--nw-primary, #2F6BFF);
}
.glass-surface :is(.row.active, .tab.active, .is-selected):hover {
  background-color: var(--nw-glass-active-bg-hover, rgba(47, 107, 255, 0.18));
}

/* A tab face is painted inside its hit box: selection, keyboard focus and
   dragging never change the measured widths used by either scroller. */
.nw-tab {
  border-radius: var(--nw-radius-sm);
  background: transparent;
  color: var(--nw-text-primary);
}
.nw-tab:where(:not(.disabled, [aria-disabled='true'])):hover {
  background: var(--nw-bg-hover);
  box-shadow: inset 0 0 0 1px var(--nw-border-soft), var(--nw-shadow-control);
}
.nw-tab.active {
  background: var(--nw-bg-elevated);
  outline: 1px solid var(--nw-primary);
  outline-offset: -1px;
  box-shadow: var(--nw-shadow-control);
}
.nw-tab.active:where(:not(.disabled, [aria-disabled='true'])):hover {
  background: var(--nw-hover-surface);
  box-shadow: var(--nw-shadow-raised);
}
.nw-tab:not(.disabled, [aria-disabled='true']):active { background: var(--nw-bg-pressed); box-shadow: none; }
.nw-tab:focus-visible,
.nw-tab:has(> [role="tab"]:focus-visible),
.nw-tab.dragging {
  outline: 2px solid var(--nw-primary);
  outline-offset: -2px;
}
.nw-tab > [role="tab"]:focus-visible { outline: none; }
.nw-tab.dragging, .nw-tab.dragging:is(:active, :hover) {
  background: var(--nw-bg-elevated);
  box-shadow: var(--nw-shadow-raised);
}

/* The frame belongs to the outer field, not the borderless textarea inside it. */
.nw-field {
  background: var(--nw-bg-elevated);
  border: 1px solid var(--nw-border);
  border-radius: var(--nw-radius-md);
  box-shadow: var(--nw-shadow-control);
}
.nw-field:hover { border-color: var(--nw-border-strong); }
.nw-field:focus-within {
  border-color: var(--nw-primary);
  box-shadow: inset 0 0 0 1px var(--nw-primary), var(--nw-shadow-raised);
}

:where(button, [role="menuitem"]):focus-visible {
  outline: 2px solid var(--nw-primary);
  outline-offset: -2px;
}
.n-button:focus-visible {
  outline: 2px solid var(--nw-primary);
  outline-offset: 1px;
}
.n-button:not(:disabled):hover > .n-button__border {
  box-shadow: var(--nw-shadow-control);
}
.n-button:not(:disabled):active > .n-button__border { box-shadow: none; }

/* ── Unified hover popup style ────────────────────────────────────────
   Every Naive UI hover popup reads as "thin frame, soft shadow"; tokens
   come from themeOverrides.Tooltip, the border is added here. */
.n-popover.n-popover-shared {
  border: 1px solid var(--nw-border, #E5E7EB);
  max-width: 280px;
  word-break: break-word;
  line-height: 1.5;
}
.n-popover.n-popover-shared .n-popover__content {
  word-break: break-word;
}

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
