import '@/polyfills/safari.js'
import { createApp } from 'vue'
import App from './App.vue'
import router from './router/Index.js'
import { initThemeFromCache } from '@/theme/ThemeRuntime.js'
import 'vfonts/Lato.css'
import 'katex/dist/katex.min.css'
import i18n, { initLocale } from '@/i18n/Index.js'

// Hydrate the cached theme and language *before* mounting so the first paint
// already matches the user's choice; /api/settings refines them once loaded.
initThemeFromCache()
initLocale()

const app = createApp(App)
app.use(i18n)
app.use(router)
app.mount('#app')
