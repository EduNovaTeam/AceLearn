<template>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <template v-if="kind === 'edit'">
      <path d="m14.5 4.5 5 5M3.5 20.5l1.3-5.3L16.1 3.9a2.1 2.1 0 0 1 3 0l1 1a2.1 2.1 0 0 1 0 3L8.8 19.2Z" />
      <path d="M13 21h8" />
    </template>
    <template v-else>
      <rect x="3" y="8" width="13" height="13" rx="4" />
      <path d="M8 4a4 4 0 0 1 3-1h6a4 4 0 0 1 4 4v6a4 4 0 0 1-2 3.5" />
    </template>
  </svg>
</template>

<script setup>
defineProps({ kind: { type: String, default: 'copy' } })
</script>
