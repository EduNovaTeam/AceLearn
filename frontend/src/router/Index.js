import { createRouter, createWebHistory } from 'vue-router'

const MainPage = () => import('@/page/MainPage.vue')

// `/` is the upload page (single courseware upload); `/read/<session id>` opens
// that session. Both share one MainPage instance so the sidebar never remounts.
const routes = [
  { path: '/', name: 'main', component: MainPage },
  { path: '/read/:sessionId', name: 'read', component: MainPage },
  { path: '/settings', name: 'settings', component: () => import('@/page/SettingsPage.vue') },
  { path: '/search', name: 'search', component: () => import('@/page/SearchPage.vue') },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
})

export default router
