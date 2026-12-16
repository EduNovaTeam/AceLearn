import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

// Dev: Vite serves the page and proxies /api to the local AceLearn server.
// Production (Electron) serves this build through the same server.
const backend = process.env.DECKRUSH_BACKEND || 'http://127.0.0.1:3000'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: true,
    // Share only renderer-safe definitions with the local server.
    fs: { allow: [
      '.',
      fileURLToPath(new URL('../src/lib/shortcuts.ts', import.meta.url)),
      fileURLToPath(new URL('../src/lib/ui-font-size.ts', import.meta.url)),
      fileURLToPath(new URL('../src/lib/translation-limits.ts', import.meta.url)),
    ] },
    proxy: {
      '/api': {
        target: backend,
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.js'],
    setupFiles: ['tests/setup.js'],
    testTimeout: 20000,
  },
})
