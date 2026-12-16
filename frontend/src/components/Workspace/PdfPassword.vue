<template>
  <AppModal
    v-if="request" show :title="t('pdfPassword.title')" width="min(410px, 92vw)"
    :close-on-mask="false" @close="cancel"
  >
    <div class="password-body" data-testid="pdf-password">
      <strong v-if="request.fileName">{{ request.fileName }}</strong>
      <span>{{ t('pdfPassword.hint') }}</span>
      <n-input
        ref="field" v-model:value="password" type="password"
        :placeholder="t('pdfPassword.label')" :status="request.incorrect ? 'error' : undefined"
        :input-props="{ 'aria-label': t('pdfPassword.label'), autocomplete: 'off', spellcheck: false, autocapitalize: 'none', autocorrect: 'off' }"
        @keydown.enter="submit"
      />
      <n-text v-if="request.incorrect" role="alert" type="error">{{ t('pdfPassword.incorrect') }}</n-text>
    </div>
    <template #footer>
      <div class="password-actions">
        <n-button @click="cancel">{{ t('common.cancel') }}</n-button>
        <n-button type="primary" :disabled="!password" @click="submit">{{ t('pdfPassword.open') }}</n-button>
      </div>
    </template>
  </AppModal>
</template>

<script setup>
import { nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { NButton, NInput, NText } from 'naive-ui'
import AppModal from '@/components/AppModal.vue'
import { t } from '@/i18n/Index.js'

const field = ref(null)
const request = shallowRef(null)
const password = ref('')

function finish(value) {
  const pending = request.value
  request.value = null
  password.value = ''
  pending?.respond(value)
}

function cancel() { finish(null) }
function submit(event) {
  if (password.value && !event.isComposing && event.keyCode !== 229 && !event.repeat) finish(password.value)
}

function ask(next) {
  cancel()
  request.value = next
  nextTick(() => field.value?.focus())
}

onBeforeUnmount(cancel)
defineExpose({ ask })
</script>

<style scoped>
.password-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-wrap: anywhere;
  color: var(--nw-text-secondary);
  font-size: calc(13px * var(--nw-ui-scale, 1));
  line-height: 1.6;
}
.password-body strong { color: var(--nw-text-primary); }
.password-actions { display: flex; justify-content: flex-end; gap: 10px; }
</style>
