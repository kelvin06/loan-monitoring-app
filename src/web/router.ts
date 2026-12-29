import { nextTick } from 'vue'
import { createRouter, createWebHistory, START_LOCATION } from 'vue-router'
import HomePage from './pages/HomePage.vue'
import NotFoundPage from './pages/NotFoundPage.vue'

declare module 'vue-router' {
  interface RouteMeta {
    title: string
  }
}

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: HomePage, meta: { title: 'Home' } },
    { path: '/:pathMatch(.*)*', component: NotFoundPage, meta: { title: 'Page not found' } },
  ],
  scrollBehavior: (_to, _from, savedPosition) => savedPosition ?? { top: 0 },
})

router.afterEach((to, from, failure) => {
  if (failure) return
  document.title = `${to.meta.title} - Loan App`
  // After moving between pages, put focus on the new heading. Not on the first load.
  if (from !== START_LOCATION && to.path !== from.path) {
    void nextTick(() => document.querySelector('h1')?.focus({ preventScroll: true }))
  }
})
