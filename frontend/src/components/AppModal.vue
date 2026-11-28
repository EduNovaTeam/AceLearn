<!--
  AppModal.vue
  ------------
  Reusable centered modal shell used across the app whenever a dialog
  should:
    - dim the background with a blurred overlay,
    - center vertically + horizontally on the viewport,
    - be dismissible via the close button, ESC, or backdrop click.

  Render pipeline:
    Teleport-to-body  →  fixed-overlay (mask + blur)  →  centered card.
    The card itself owns its inner padding/scroll; AppModal just
    enforces the consistent shell so every modal looks the same.

  Props:
    show           — v-model:show, controls visibility.
    width          — CSS width (default: min(560px, 92vw)).
    maxHeight      — CSS max-height (default: 80vh).
    closeOnMask    — clicking the dim overlay closes the modal (default true).
    closeOnEsc     — pressing ESC closes the modal (default true).
    showClose      — render the top-right close button (default true).
    title          — optional title rendered in the card header slot.
    bodyPadding    — pass-through CSS for the body container padding.

  Slots:
    header         — header content. Defaults to the title prop.
    default        — body content.
    footer         — optional footer.

  Emits:
    update:show    — used with v-model:show.
    close          — fired on ESC / mask / close button.
-->
<template>
  <Teleport to="body">
    <Transition name="app-modal-fade">
      <div
        v-if="show"
        class="app-modal-overlay"
        :class="{ 'app-modal-overlay--blurred': blurBackground }"
        @mousedown.self="onMaskMousedown"
      >
        <div
          class="app-modal-card glass-surface"
          :style="cardStyle"
          role="dialog"
          aria-modal="true"
          :aria-label="title || undefined"
          @mousedown.stop
        >
          <header v-if="hasHeader" class="app-modal-header">
            <slot name="header">
              <span class="app-modal-title">{{ title }}</span>
            </slot>
            <button
              v-if="showClose"
              class="app-modal-close"
              type="button"
              :aria-label="t('common.close')"
              @click="emitClose('close-btn')"
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M3 3l10 10M13 3L3 13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              </svg>
            </button>
          </header>

          <div class="app-modal-body" :style="{ padding: bodyPadding }">
            <slot />
          </div>

          <footer v-if="$slots.footer" class="app-modal-footer">
            <slot name="footer" />
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { t } from '@/i18n/Index.js'
import { computed, onBeforeUnmount, useSlots, watch } from 'vue'

const props = defineProps({
  show: { type: Boolean, default: false },
  blurBackground: { type: Boolean, default: false },
  width: { type: String, default: 'min(560px, 92vw)' },
  maxHeight: { type: String, default: '80vh' },
  // When set, the modal is rendered at a fixed height (overrides maxHeight
  // for sizing). Used by host modals that want a stable shell so internal
  // expand/collapse sections don't make the whole card resize.
  height: { type: String, default: '' },
  closeOnMask: { type: Boolean, default: true },
  closeOnEsc: { type: Boolean, default: true },
  showClose: { type: Boolean, default: true },
  title: { type: String, default: '' },
  bodyPadding: { type: String, default: '16px 20px' },
})
const emit = defineEmits(['update:show', 'close'])

const slots = useSlots()
const hasHeader = computed(() => Boolean(props.title || slots.header || props.showClose))
const cardStyle = computed(() => {
  const style = { width: props.width, maxHeight: props.maxHeight }
  if (props.height) {
    style.height = props.height
    // `maxHeight` is redundant once `height` is set; keep it as a safety
    // ceiling for very small viewports where `height` could overflow.
  }
  return style
})

function emitClose(reason) {
  emit('update:show', false)
  emit('close', reason)
}

function onMaskMousedown() {
  if (props.closeOnMask) emitClose('mask')
}

function onKeydown(e) {
  if (e.key === 'Escape' && props.closeOnEsc && props.show) {
    e.preventDefault()
    emitClose('esc')
  }
}

watch(
  () => props.show,
  (open) => {
    if (typeof window === 'undefined') return
    if (open) {
      window.addEventListener('keydown', onKeydown)
    } else {
      window.removeEventListener('keydown', onKeydown)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown)
})
</script>

<style scoped>
.app-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: transparent;
}

.app-modal-overlay--blurred {
  -webkit-backdrop-filter: blur(var(--nw-glass-blur));
  backdrop-filter: blur(var(--nw-glass-blur));
}

.app-modal-card {
  position: relative;
  display: flex;
  flex-direction: column;
  background: var(--nw-glass-bg, rgba(255, 255, 255, 0.72));
  /* Unified glass blur — matches LoadingTerminal / ContentPreviewPanel.tab-bar
     / ChatComposer / SideBar.floating / ProgressBar / NowledgeCanvas
     floating-indicator (all `blur(--nw-glass-blur) saturate(1.6)`). Previously
     this card used a stronger blur(50px) saturate(180%) which made it visually
     disconnected from the rest of the glass surfaces. */
  -webkit-backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  backdrop-filter: blur(var(--nw-glass-blur, 10px)) saturate(1.6);
  border: 1px solid var(--nw-glass-border, rgba(255, 255, 255, 0.45));
  border-radius: var(--nw-radius-lg, 14px);
  box-shadow: 0 8px 32px rgba(15, 23, 42, 0.12),
              0 2px 8px rgba(15, 23, 42, 0.06);
  overflow: hidden;
  min-width: 280px;
  min-height: 80px;
  /* Host modals may switch width/maxHeight while open (e.g. the subscription
     panel swapping from the management view to the renewal view); ease the
     shell instead of snapping. Height stays content-driven, so callers that
     need an animated height give their own container an explicit value. */
  transition: width 320ms cubic-bezier(0.4, 0, 0.2, 1),
              max-height 320ms cubic-bezier(0.4, 0, 0.2, 1);
}

.app-modal-header {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px 14px 20px;
  border-bottom: 1px solid var(--nw-border-soft, #eef0f3);
}
.app-modal-title {
  flex: 1 1 auto;
  font-size: 15px;
  font-weight: 600;
  color: var(--nw-text-primary, #1f2329);
}
.app-modal-close {
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--nw-text-secondary, #5a6470);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 120ms ease, color 120ms ease;
}
.app-modal-close:hover {
  background: var(--nw-glass-hover-bg-strong, rgba(15, 23, 42, 0.10));
  color: var(--nw-text-primary, #1f2329);
}

.app-modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

.app-modal-footer {
  flex: 0 0 auto;
  padding: 12px 20px;
  border-top: 1px solid var(--nw-border-soft, #eef0f3);
  background: var(--nw-bg-alt, #f6f7f9);
}

/* Fade + scale-in for the overlay + card. Using `app-modal-fade-*` classes
   on the overlay only (Vue's <Transition>) keeps the DOM teardown timing
   correct; the inner card scales via the same animation. */
.app-modal-fade-enter-active,
.app-modal-fade-leave-active {
  transition: opacity 200ms ease;
}
.app-modal-fade-enter-from,
.app-modal-fade-leave-to {
  opacity: 0;
}
.app-modal-fade-enter-active .app-modal-card,
.app-modal-fade-leave-active .app-modal-card {
  transition: transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 200ms ease;
}
.app-modal-fade-enter-from .app-modal-card,
.app-modal-fade-leave-to .app-modal-card {
  transform: scale(0.96) translateY(6px);
  opacity: 0;
}
</style>
