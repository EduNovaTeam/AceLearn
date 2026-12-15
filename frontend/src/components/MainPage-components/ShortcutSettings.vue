<template>
  <div class="shortcut-settings">
    <div class="toolbar">
      <n-input v-model:value="query" clearable :placeholder="t('shortcuts.search')"
        :input-props="{ 'aria-label': t('shortcuts.search') }" data-testid="shortcut-filter">
        <template #prefix><n-icon :component="SearchOutline" /></template>
      </n-input>
      <n-button secondary :disabled="saving || !modified" data-testid="shortcut-reset-all"
        @click="resetAll" @blur="confirmReset = false">
        {{ t(confirmReset ? 'shortcuts.confirm' : 'shortcuts.reset') }}
      </n-button>
    </div>
    <p class="instructions">{{ t('shortcuts.help') }}</p>
    <p v-if="!visible.length" class="instructions" role="status">{{ t('shortcuts.empty') }}</p>
    <section v-for="[group, rows] in visible" :key="group">
      <h3>{{ t(`shortcuts.${group}`) }}</h3>
      <div v-for="[action, original, label] in rows" :key="action" class="binding">
        <div class="label">
          {{ t(label) }}
          <small v-if="changed(action)">{{ t('shortcuts.default', { key: shortcutLabel(original) }) }}</small>
        </div>
        <button type="button" class="binding-key" :class="{ changed: changed(action) }"
          :data-recording="recording === action ? '' : undefined" :data-testid="`shortcut-key-${action}`"
          :aria-label="`${t(label)}: ${keyText(action)}`" :aria-pressed="recording === action" :disabled="saving"
          @click="start(action, $event)" @blur="cancel" @keydown="record(action, $event)">
          {{ keyText(action) }}
        </button>
        <button type="button" class="restore" :disabled="saving || !changed(action)"
          :aria-label="`${t(label)}: ${t('shortcuts.restore')}`" :data-tooltip="t('shortcuts.restore')"
          :data-testid="`shortcut-restore-${action}`" @click="assign(action, original)">
          <n-icon :size="16" :component="RefreshOutline" />
        </button>
        <div v-if="error?.action === action" class="conflict" role="alert">{{ error.message }}</div>
      </div>
    </section>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NIcon, NInput } from 'naive-ui'
import { RefreshOutline, SearchOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { bindings } from '@/composables/useShortcuts.js'
import { defaults, recordedShortcut, shortcutGroups, shortcutLabel, shortcutNames } from '@/lib/shortcuts.js'

const props = defineProps({ overrides: { type: Object, default: () => ({}) }, saving: Boolean })
const emit = defineEmits(['change'])
const query = ref('')
const recording = ref('')
const error = ref(null)
const confirmReset = ref(false)
const modified = computed(() => Object.keys(props.overrides).length > 0)
const groups = Object.entries(shortcutGroups)
const compact = value => value.replace(/\s/g, '').toLowerCase()
const visible = computed(() => {
  const term = compact(query.value)
  if (!term) return groups
  return groups.map(([group, rows]) => [group, rows.filter(([action, , label]) =>
    compact(t(label)).includes(term) || compact(bindings.value.labels[action] || '').includes(term),
  )]).filter(([, rows]) => rows.length)
})

function changed(action) { return Object.hasOwn(props.overrides, action) }
function keyText(action) {
  if (recording.value === action) return t('shortcuts.record')
  return bindings.value.labels[action] || t('shortcuts.none')
}
function cancel() {
  recording.value = ''
  error.value = null
}
function start(action, event) {
  event.currentTarget.focus()
  error.value = null
  recording.value = recording.value === action ? '' : action
}
function assign(action, chord) {
  const owner = bindings.value.commands.get(chord)
  if (owner && owner !== action) {
    error.value = { action, message: t('shortcuts.conflict', { key: shortcutLabel(chord), action: t(shortcutNames[owner]) }) }
    return
  }
  cancel()
  if (chord === bindings.value.chords[action]) return
  const next = { ...props.overrides }
  if (chord === defaults[action]) delete next[action]
  else next[action] = chord
  emit('change', next)
}
function record(action, event) {
  if (recording.value !== action) return
  if (event.key === 'Tab' && !event.ctrlKey) return
  event.preventDefault()
  event.stopPropagation()
  if (event.repeat || event.isComposing || event.keyCode === 229 || ['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return
  if (event.key === 'Escape') return cancel()
  if (event.key === 'Backspace' || event.key === 'Delete') return assign(action, '')
  const chord = recordedShortcut(event, action)
  if (chord) assign(action, chord)
  else error.value = { action, message: t('shortcuts.invalid') }
}
function resetAll() {
  cancel()
  if (!confirmReset.value) {
    confirmReset.value = true
    return
  }
  confirmReset.value = false
  emit('change', {})
}
onMounted(() => window.addEventListener('blur', cancel))
onBeforeUnmount(() => window.removeEventListener('blur', cancel))
</script>

<style scoped>
.shortcut-settings { padding: 4px 22px 12px; color: var(--nw-text-primary); }
.toolbar { display: flex; align-items: center; gap: 12px; }
.toolbar :deep(.n-input) { flex: 1; min-width: 0; }
.instructions, small { display: block; color: var(--nw-text-secondary); font-size: calc(12.5px * var(--nw-ui-scale, 1)); line-height: 1.5; }
.instructions { margin: 8px 0; }
h3 { font-size: calc(13px * var(--nw-ui-scale, 1)); margin: 20px 0 4px; color: var(--nw-primary); }
.binding {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 28px;
  align-items: center;
  gap: 4px 10px;
  min-height: 43px;
  padding-block: 6px;
  font-size: calc(14px * var(--nw-ui-scale, 1));
}
.binding + .binding { border-top: 1px solid var(--nw-border-soft); }
.binding-key, .restore {
  display: inline-grid;
  place-items: center;
  min-height: 29px;
  border: 1px solid transparent;
  border-radius: var(--nw-radius);
  font: inherit;
  font-size: calc(13px * var(--nw-ui-scale, 1));
  color: var(--nw-text-secondary);
  cursor: pointer;
  background: transparent;
}
.binding-key { min-width: 132px; padding: 4px 10px; background: var(--nw-bg-base); border-color: var(--nw-border-control); }
.binding-key.changed, .restore:enabled { color: var(--nw-primary); }
button:enabled:hover { border-color: var(--nw-border-hover); }
button:disabled { cursor: default; }
.restore:disabled { opacity: 0.3; }
.binding-key[data-recording], button:focus-visible {
  outline: 2px solid var(--nw-primary);
  outline-offset: 1px;
  color: var(--nw-primary);
  background: color-mix(in srgb, var(--nw-primary) 8%, var(--nw-bg-base));
}
.conflict { grid-column: 1 / -1; color: var(--nw-error, var(--nw-text-primary)); font-size: calc(13px * var(--nw-ui-scale, 1)); text-align: right; }
</style>
