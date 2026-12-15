<!--
  Side column of the learning area, used twice: the explanation column on the
  left and the chat column on the right. The three columns are a plain split
  layout: each side column fills its full height, separated from the preview by
  a 1px divider; the divider drags the width (12px zone, 1px line, 4×40 pill).
  Collapsing narrows the column to a
  44px strip with the expand button (260ms); the content
  keeps its width and slides out under the clip, so it never reflows, and stays
  mounted while collapsed. `retracted` takes the column out of the layout
  (width 0, inert); clearing it slides the column in at its preferred state
  (full width, or the 44px strip when collapsed).
-->
<template>
  <div
    class="side-slot"
    :class="[`side-${side}`, { collapsed: preferences.collapsed, retracted, resizing: draftWidth !== null }]"
    :style="{ '--panel-width': `${shownWidth}px`, width: `${slotWidth}px` }"
    :data-testid="`${name}-slot`"
  >
    <div class="side-clip">
      <aside
        class="side-track"
        :class="{ collapsed: preferences.collapsed, retracted }"
        :data-testid="`${name}-panel`"
        :aria-label="t(`${name}.panelLabel`)"
      >
        <div class="side-body" :aria-hidden="preferences.collapsed || retracted" :inert="preferences.collapsed || retracted ? '' : undefined">
          <n-button
            circle
            quaternary
            size="small"
            class="side-collapse-btn"
            :data-testid="`${name}-collapse`"
            :data-shortcut="`${name}Panel`"
            :aria-label="t(`${name}.collapse`)"
            data-tooltip
            @click="toggle(true)"
          >
            <template #icon><n-icon :size="16" :component="side === 'right' ? ChevronForwardOutline : ChevronBackOutline" /></template>
          </n-button>
          <slot />
        </div>
      </aside>
    </div>
    <div
      v-if="!preferences.collapsed && !retracted"
      class="panel-resize-zone"
      role="separator"
      aria-orientation="vertical"
      :aria-label="t(`${name}.resizeLabel`)"
      :aria-valuemin="spec.min"
      :aria-valuemax="spec.max"
      :aria-valuenow="Math.round(shownWidth)"
      :data-tooltip="t(`${name}.resizeTitle`)"
      tabindex="0"
      @pointerdown="startResize"
      @pointermove="moveResize"
      @pointerup="endResize"
      @pointercancel="endResize"
      @dblclick="onChange({ width: spec.width })"
      @keydown="onResizeKey"
    ><span class="panel-resize-handle" /></div>
    <!-- 收起后的竖栏：只有展开键（28px 按钮）。 -->
    <div v-if="preferences.collapsed && !retracted" class="side-collapsed-rail">
      <n-button
        secondary
        size="small"
        class="side-rail-btn"
        :data-testid="`${name}-expand`"
        :data-shortcut="`${name}Panel`"
        :aria-label="t(`${name}.expand`)"
        data-tooltip
        @click="toggle(false)"
      >
        <template #icon><n-icon :size="16" :component="side === 'right' ? ChevronBackOutline : ChevronForwardOutline" /></template>
      </n-button>
      <span v-if="generating" class="side-rail-badge" role="status" :aria-label="t(`${name}.generatingLabel`)" />
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ChevronBackOutline, ChevronForwardOutline } from '@vicons/ionicons5'
import { t } from '@/i18n/Index.js'
import { boundPanelWidth, panelSlot } from '@/lib/layout/panels.js'

const props = defineProps({
  /** 'chat' | 'explanation': test ids `${name}-panel` / `-collapse` / `-expand` and i18n keys `${name}.*`. */
  name: { type: String, required: true },
  /** Which edge of the learning area the column sits on; the divider is on the other edge. */
  side: { type: String, default: 'right', validator: value => value === 'left' || value === 'right' },
  preferences: { type: Object, required: true },
  /** PanelSpec: default width and the stored-width range. */
  spec: { type: Object, required: true },
  /** Actual width in the current area (the preference bounded by the room left for the preview). */
  width: { type: Number, required: true },
  /** Largest width a drag may reach with the other column as it is now. */
  max: { type: Number, required: true },
  onChange: { type: Function, required: true },
  generating: { type: Boolean, default: false },
  /** Out of the layout (width 0, not interactive); clearing it slides the column in. */
  retracted: { type: Boolean, default: false },
})
const emit = defineEmits(['toggled'])

const draftWidth = ref(null)
const shownWidth = computed(() => draftWidth.value ?? props.width)
const slotWidth = computed(() => (props.retracted ? 0 : panelSlot(props.preferences, shownWidth.value)))
/** Dragging towards the preview widens the column: leftwards for the right column, rightwards for the left one. */
const grow = computed(() => (props.side === 'right' ? -1 : 1))
const bounded = (value) => boundPanelWidth(value, props.spec, props.max)
let drag = null

function toggle(collapsed) {
  props.onChange({ collapsed })
  emit('toggled', collapsed)
}
defineExpose({ toggle })

function startResize(event) {
  if (event.button !== 0 || props.preferences.collapsed) return
  event.preventDefault()
  drag = { id: event.pointerId, x: event.clientX, width: props.width }
  draftWidth.value = props.width
  event.currentTarget.setPointerCapture?.(event.pointerId)
}

function moveResize(event) {
  if (!drag || drag.id !== event.pointerId) return
  draftWidth.value = bounded(drag.width + (event.clientX - drag.x) * grow.value)
}

function endResize(event) {
  if (!drag || drag.id !== event.pointerId) return
  drag = null
  const next = draftWidth.value
  draftWidth.value = null
  if (next !== null && next !== props.preferences.width) props.onChange({ width: next })
}

function onResizeKey(event) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  const direction = event.key === 'ArrowRight' ? 1 : -1
  props.onChange({ width: bounded(props.width + 16 * direction * grow.value) })
}
</script>

<style scoped>
/* A column of the split layout: full height, flat, a 1px divider on the side facing the preview. */
.side-slot {
  position: relative;
  /* Above the preview so the divider's drag zone can reach over its edge. */
  z-index: 1;
  flex: 0 0 auto;
  box-sizing: border-box;
  height: 100%;
  min-width: 0;
  background: var(--nw-bg-base);
  transition: width 260ms cubic-bezier(.4, 0, .2, 1);
}
.side-left { border-right: 1px solid var(--nw-border-soft); }
.side-right { border-left: 1px solid var(--nw-border-soft); }
.side-slot.resizing { transition: none; user-select: none; }
.side-slot.retracted { border-width: 0; }
.side-clip { position: absolute; inset: 0; overflow: hidden; }
/* The content keeps its full width and is anchored at the divider, so collapsing slides it out. */
.side-track {
  position: absolute;
  top: 0;
  bottom: 0;
  width: calc(var(--panel-width, 400px) - 1px);
  min-width: 0;
  visibility: visible;
}
.side-left .side-track { right: 0; }
.side-right .side-track { left: 0; }
/* Hidden only once the column has finished narrowing. */
.side-track.collapsed,
.side-track.retracted { visibility: hidden; transition: visibility 0s 260ms; }
.side-body {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
}
.side-body > :deep(:not(.side-collapse-btn)) { flex: 1 1 auto; min-width: 0; }
/* The collapse button sits at the top on the divider side: top-right of the left column, top-left of the right column. */
.side-collapse-btn {
  position: absolute;
  top: 10px;
  z-index: 5;
  color: var(--nw-text-tertiary);
}
.side-left .side-collapse-btn { right: 10px; }
.side-right .side-collapse-btn { left: 10px; }
/* Resize zone: 12px zone centred on the divider, 1px line, 4×40 pill. */
.panel-resize-zone {
  position: absolute;
  top: 0;
  z-index: 6;
  width: 12px;
  height: 100%;
  cursor: col-resize;
  touch-action: none;
}
.side-left .panel-resize-zone { right: -7px; }
.side-right .panel-resize-zone { left: -7px; }
.panel-resize-zone::before {
  content: "";
  position: absolute;
  top: 0;
  left: 6px;
  width: 1px;
  height: 100%;
  background: transparent;
  transition: background 150ms;
}
.panel-resize-handle {
  position: absolute;
  top: 50%;
  left: 6px;
  width: 4px;
  height: 40px;
  border-radius: 999px;
  background: var(--nw-border-strong);
  opacity: 0;
  transform: translate(-50%, -50%);
  transition: opacity 150ms;
}
.panel-resize-zone:hover::before,
.side-slot.resizing .panel-resize-zone::before { background: var(--nw-border-strong); }
.panel-resize-zone:hover .panel-resize-handle,
.panel-resize-zone:focus-visible .panel-resize-handle,
.side-slot.resizing .panel-resize-handle { opacity: 1; }
.panel-resize-zone:focus-visible { outline: none; }
.panel-resize-zone:focus-visible .panel-resize-handle { background: var(--nw-primary); }
/* The collapsed strip: the expand button at the top, where the collapse button was. */
.side-collapsed-rail {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  justify-content: center;
  padding-top: 10px;
  pointer-events: none;
}
.side-rail-btn {
  position: relative;
  pointer-events: auto;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: var(--nw-radius);
  animation: side-rail-in 200ms 120ms ease both;
}
.side-rail-badge {
  position: absolute;
  top: 6px;
  left: calc(50% + 10px);
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--nw-primary);
  box-shadow: 0 0 0 2px var(--nw-bg-base);
  animation: side-badge-pulse 1.2s ease-in-out infinite;
}
@keyframes side-rail-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes side-badge-pulse { 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) {
  .side-slot,
  .side-track.collapsed { transition: none; }
  .side-rail-btn,
  .side-rail-badge { animation: none; }
}
</style>
