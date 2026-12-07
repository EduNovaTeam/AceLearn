<template>
  <n-tooltip trigger="hover">
    <template #trigger>
      <span class="context-budget" tabindex="0" data-testid="context-budget" :aria-label="label">
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
          <circle cx="10" cy="10" r="7" fill="none" class="budget-border" stroke-width="3.5" />
          <circle cx="10" cy="10" r="7" fill="none" class="budget-track" stroke-width="2" />
          <circle cx="10" cy="10" r="7" fill="none" class="budget-used" stroke-width="2"
            pathLength="100" :stroke-dasharray="`${used} 100`" transform="rotate(-90 10 10)" />
        </svg>
      </span>
    </template>
    <div data-testid="context-budget-tooltip">{{ values }}</div>
    <div v-if="budget.estimated" class="budget-note">{{ t('messageActions.estimated') }}</div>
  </n-tooltip>
</template>

<script setup>
import { computed } from 'vue'
import { NTooltip } from 'naive-ui'
import { locale, t } from '@/i18n/Index.js'

const props = defineProps({ budget: { type: Object, required: true } })
const percent = computed(() => 100 * props.budget.usedTokens / props.budget.contextWindow)
const used = computed(() => Math.max(0, Math.min(100, percent.value)))
const values = computed(() => {
  const number = new Intl.NumberFormat(locale.value)
  return `${number.format(props.budget.usedTokens)} | ${number.format(props.budget.contextWindow)} | ${percent.value.toFixed(1)}%`
})
const label = computed(() => `${t('messageActions.budget')}: ${values.value}`)
</script>

<style scoped>
.context-budget { display: inline-flex; align-items: center; color: var(--nw-primary); cursor: help; }
.budget-track { stroke: var(--nw-bg-base); }
.budget-border, .budget-used { stroke: currentColor; }
.budget-note { font-size: 11px; opacity: 0.75; }
</style>
