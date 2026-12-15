<template>
  <AppModal :show="show" :title="t('shortcuts.title')" width="min(810px, 95vw)" max-height="90vh"
    body-padding="0" @update:show="emit('update:show', $event)">
    <div ref="guide" class="shortcut-guide" tabindex="-1" data-testid="shortcut-guide">
      <section v-for="(rows, group) in shortcutGroups" :key="group">
        <h3>{{ t(`shortcuts.${group}`) }}</h3>
        <dl>
          <div v-for="[action, , label] in rows" :key="action" class="shortcut-row">
            <dt>{{ t(label) }}</dt>
            <dd><kbd class="shortcut-key">{{ shortcutLabels[action] }}</kbd></dd>
          </div>
        </dl>
      </section>
    </div>
  </AppModal>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue'
import AppModal from '@/components/AppModal.vue'
import { t } from '@/i18n/Index.js'
import { shortcutGroups, shortcutLabels } from '@/lib/shortcuts.js'

const props = defineProps({ show: Boolean })
const emit = defineEmits(['update:show'])
const guide = ref(null)
let previousFocus
watch(() => props.show, async open => {
  if (open) previousFocus = document.activeElement
  await nextTick()
  if (open) guide.value?.focus({ preventScroll: true })
  else previousFocus?.focus({ preventScroll: true })
})
</script>

<style scoped>
.shortcut-guide {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
  gap: 20px 36px;
  padding: 18px 24px 22px;
  outline: none;
}
h3 { color: var(--nw-primary); font-size: 14px; margin: 0 0 6px; }
dl, dd { margin: 0; }
.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 31px;
  font-size: 13px;
  color: var(--nw-text-primary);
}
.shortcut-row + .shortcut-row { border-top: 1px solid var(--nw-border-soft); }
</style>
