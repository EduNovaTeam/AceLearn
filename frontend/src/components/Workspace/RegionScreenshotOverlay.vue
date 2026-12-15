<!--
  Region screenshot over the learning area (the chat composer's screenshot button): a faint dark mask with a
  crosshair; press and drag to frame an area, then 「取消 / 确认」 appear at the frame's bottom right (Esc cancels,
  Enter confirms; a frame under 12px is treated as a stray click). Confirming hides the overlay, waits until that is
  painted and emits `confirm` with the frame in viewport CSS pixels; the host captures the window there (exactly as
  it is on screen) and closes the overlay. The overlay itself never captures anything.

  Position contract: the host element (`root`) is `position: relative`; the overlay fills it (`absolute; inset: 0`)
  and works in root-local pixels.
-->
<template>
  <div
    ref="overlayEl"
    class="region-shot"
    :class="{ 'has-selection': !!rect, capturing }"
    data-testid="screenshot-overlay"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <div v-if="!rect" class="region-shot-hint">{{ t('chat.screenshotHint') }}</div>
    <div v-if="rect" class="region-shot-box" data-testid="screenshot-selection" :style="boxStyle" />
    <span v-if="rect" ref="sizeEl" class="region-shot-size" data-testid="screenshot-size" :style="sizeStyle">
      {{ Math.round(rect.w) }} × {{ Math.round(rect.h) }}
    </span>
    <div
      v-if="rect && !dragging"
      class="region-shot-actions"
      :style="actionsStyle"
      @pointerdown.stop
      @pointerup.stop
      @click.stop
    >
      <n-button class="region-shot-cancel" size="small" data-testid="screenshot-cancel" :disabled="capturing" @click="cancel">
        {{ t('chat.screenshotCancel') }}
      </n-button>
      <n-button size="small" type="primary" data-testid="screenshot-confirm" :loading="capturing" @click="confirm">
        {{ t('chat.screenshotConfirm') }}
      </n-button>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref } from 'vue'
import { NButton } from 'naive-ui'
import { t } from '@/i18n/Index.js'
import { MIN_SELECTION } from '@/lib/learning/screenshots.js'

const props = defineProps({
  /** Element the overlay covers; the frame is measured in its local pixels. */
  root: { type: Object, default: null },
})
const emit = defineEmits(['confirm', 'cancel'])

const ACTIONS_MIN_WIDTH = 148
const ACTIONS_HEIGHT = 34
/** Space between the size label and the frame's top edge. */
const SIZE_GAP = 3

const overlayEl = ref(null)
const sizeEl = ref(null)
const rect = ref(null)
const dragging = ref(false)
const capturing = ref(false)
const hostSize = ref({ width: 0, height: 0 })
/** Rendered size of the size label (it changes with the digits). */
const sizeLabel = ref({ width: 0, height: 0 })
let anchor = { x: 0, y: 0 }

function rootElement() {
  return props.root || overlayEl.value?.parentElement || null
}

function measureHost() {
  const box = rootElement()?.getBoundingClientRect()
  if (box) hostSize.value = { width: box.width, height: box.height }
}

const clamp = (value, max) => Math.max(0, Math.min(max, value))

function pointInRoot(event) {
  const box = rootElement()?.getBoundingClientRect()
  if (!box) return { x: 0, y: 0 }
  return { x: clamp(event.clientX - box.left, box.width), y: clamp(event.clientY - box.top, box.height) }
}

/** Resolves once the browser has painted the current DOM (a full frame boundary, not just a microtask). */
function painted() {
  const { promise, resolve } = Promise.withResolvers()
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  return promise
}

function onPointerDown(event) {
  if (capturing.value || (event.button != null && event.button !== 0)) return
  measureHost()
  anchor = pointInRoot(event)
  dragging.value = true
  rect.value = { x: anchor.x, y: anchor.y, w: 0, h: 0 }
  try { overlayEl.value?.setPointerCapture?.(event.pointerId) } catch { /* moves still arrive without capture */ }
  event.preventDefault()
}

function onPointerMove(event) {
  if (!dragging.value) return
  const point = pointInRoot(event)
  rect.value = {
    x: Math.min(anchor.x, point.x),
    y: Math.min(anchor.y, point.y),
    w: Math.abs(point.x - anchor.x),
    h: Math.abs(point.y - anchor.y),
  }
}

function onPointerUp(event) {
  if (!dragging.value) return
  dragging.value = false
  try { overlayEl.value?.releasePointerCapture?.(event.pointerId) } catch { /* already released */ }
  // A stray click frames nothing: back to the plain mask, no buttons.
  if (!rect.value || rect.value.w < MIN_SELECTION || rect.value.h < MIN_SELECTION) rect.value = null
}

function cancel() {
  if (!capturing.value) emit('cancel')
}

const boxStyle = computed(() => {
  const r = rect.value
  if (!r) return null
  return { left: `${Math.round(r.x)}px`, top: `${Math.round(r.y)}px`, width: `${Math.round(r.w)}px`, height: `${Math.round(r.h)}px` }
})

// 「取消 / 确认」 sit under the frame's bottom right edge, or just inside its bottom when there is no room below;
// horizontally right-aligned to the frame and kept inside the host.
const actionsStyle = computed(() => {
  const r = rect.value
  if (!r) return null
  const host = hostSize.value
  const width = Math.max(ACTIONS_MIN_WIDTH, Math.round(r.w))
  const left = Math.max(6, Math.min(Math.round(r.x + r.w - width), Math.max(6, host.width - width - 6)))
  const below = r.y + r.h + 6
  const top = below + ACTIONS_HEIGHT + 6 <= host.height ? below : Math.max(6, r.y + r.h - ACTIONS_HEIGHT - 8)
  return { left: `${left}px`, top: `${Math.round(top)}px`, width: `${width}px` }
})

// The size label sits above the frame's top left corner. The learning area clips everything outside it, so with no
// room above the label moves just inside the frame's top edge, and near the right edge it shifts left to stay whole.
const sizeStyle = computed(() => {
  const r = rect.value
  if (!r) return null
  const { width, height } = sizeLabel.value
  const above = r.y - height - SIZE_GAP
  const top = above >= 0 ? above : r.y + SIZE_GAP
  const left = Math.max(0, Math.min(r.x - 1, hostSize.value.width - width))
  return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` }
})

onUpdated(() => {
  const label = sizeEl.value
  if (label && (label.offsetWidth !== sizeLabel.value.width || label.offsetHeight !== sizeLabel.value.height)) {
    sizeLabel.value = { width: label.offsetWidth, height: label.offsetHeight }
  }
})

async function confirm() {
  const box = rootElement()?.getBoundingClientRect()
  const selection = rect.value
  if (capturing.value || !selection || !box) return
  // Transparent while the window is captured, so neither the mask nor the frame ends up in the screenshot. It stays
  // hit-testable (opacity, not visibility), so nothing under the pointer switches to its hover look for the capture.
  capturing.value = true
  await nextTick()
  await painted()
  emit('confirm', { x: box.left + selection.x, y: box.top + selection.y, width: selection.w, height: selection.h })
}

// Capture phase: while the overlay is open Enter must never reach the composer (it would send the draft), and Esc
// must not close anything else first. IME composition keeps its Enter.
function onKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancel()
    return
  }
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
  // Focus on 「取消 / 确认」 keeps the button's own Enter activation.
  if (overlayEl.value && event.target instanceof Node && overlayEl.value.contains(event.target)) return
  event.preventDefault()
  event.stopPropagation()
  if (rect.value && !dragging.value) void confirm()
}

onMounted(() => {
  measureHost()
  window.addEventListener('resize', measureHost)
  window.addEventListener('keydown', onKeydown, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', measureHost)
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<style scoped>
/* Topmost layer of the learning area: faint dark mask + crosshair. */
.region-shot {
  position: absolute;
  inset: 0;
  z-index: 200;
  cursor: crosshair;
  touch-action: none;
  user-select: none;
  background: rgba(15, 23, 42, 0.32);
}
/* With a frame the darkening comes from the frame's spread shadow, so its inside shows the real content. */
.region-shot.has-selection { background: transparent; }
.region-shot.capturing { opacity: 0; }
.region-shot-hint {
  position: absolute;
  top: 14px;
  left: 50%;
  padding: 5px 12px;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: var(--nw-bg-elevated);
  color: var(--nw-text-secondary);
  font-size: calc(12px * var(--nw-ui-scale, 1));
  white-space: nowrap;
  transform: translateX(-50%);
  box-shadow: var(--nw-shadow-raised);
  pointer-events: none;
}
.region-shot-box {
  position: absolute;
  border: 1px solid var(--nw-primary);
  /* The 9999px spread darkens everything outside the frame. */
  box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.32);
  pointer-events: none;
}
.region-shot-size {
  position: absolute;
  pointer-events: none;
  padding: 1px 6px;
  border-radius: var(--nw-radius);
  background: var(--nw-primary);
  color: var(--nw-primary-fg);
  font-size: calc(11px * var(--nw-ui-scale, 1));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.region-shot-actions {
  position: absolute;
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
/* 「取消」 needs an opaque face: the default button is transparent and would vanish on the dark mask. */
.region-shot-cancel {
  --n-color: var(--nw-bg-elevated) !important;
  --n-color-hover: var(--nw-hover-surface) !important;
  --n-color-pressed: var(--nw-bg-base) !important;
  --n-color-focus: var(--nw-hover-surface) !important;
  --n-text-color: var(--nw-text-primary) !important;
  --n-text-color-hover: var(--nw-text-primary) !important;
  --n-text-color-pressed: var(--nw-text-primary) !important;
  --n-border: 1px solid var(--nw-border-control) !important;
  --n-border-hover: 1px solid var(--nw-border-hover) !important;
  --n-border-pressed: 1px solid var(--nw-border-hover) !important;
  --n-border-focus: 1px solid var(--nw-primary) !important;
  border: 1px solid var(--nw-border-control) !important;
  box-shadow: var(--nw-shadow-raised);
}
.region-shot-cancel:hover,
.region-shot-cancel:focus,
.region-shot-cancel:focus-visible {
  background-color: var(--nw-hover-surface) !important;
  border-color: var(--nw-border-hover) !important;
  color: var(--nw-text-primary) !important;
}
.region-shot-cancel:active { background-color: var(--nw-bg-base) !important; }
</style>
