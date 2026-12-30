import { nextTick, type Component } from 'vue'
import { createRouter, createWebHistory, START_LOCATION } from 'vue-router'
import type { Role } from '../shared/api'
import { HOME_TITLES, redirectFor } from './access'
import { documentTitle } from './format'
import AddBorrowerPage from './pages/AddBorrowerPage.vue'
import BorrowerPage from './pages/BorrowerPage.vue'
import BorrowersPage from './pages/BorrowersPage.vue'
import ChangePasswordPage from './pages/ChangePasswordPage.vue'
import HomePage from './pages/HomePage.vue'
import LendersPage from './pages/LendersPage.vue'
import LoanPage from './pages/LoanPage.vue'
import LoansPage from './pages/LoansPage.vue'
import MyLoanPage from './pages/MyLoanPage.vue'
import MyLoansPage from './pages/MyLoansPage.vue'
import NewLoanPage from './pages/NewLoanPage.vue'
import NotFoundPage from './pages/NotFoundPage.vue'
import SettingsPage from './pages/SettingsPage.vue'
import SignInPage from './pages/SignInPage.vue'
import { loadSession, session } from './session'

declare module 'vue-router' {
  interface RouteMeta {
    title: string
    /** Only this role may open the page. */
    role?: Role
  }
}

const home = (path: string, role: Role, component: Component = HomePage) => ({
  path,
  name: role,
  component,
  meta: { title: HOME_TITLES[role], role },
})

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    // Always redirected: to the role's home, the password change or sign-in.
    { path: '/', name: 'root', component: HomePage, meta: { title: 'Home' } },
    { path: '/sign-in', name: 'sign-in', component: SignInPage, meta: { title: 'Sign in' } },
    {
      path: '/change-password',
      name: 'change-password',
      component: ChangePasswordPage,
      meta: { title: 'Change password' },
    },
    home('/admin', 'admin', LendersPage),
    home('/home', 'lender'),
    home('/my', 'borrower', MyLoansPage),
    { path: '/my/:id(\\d+)', name: 'my-loan', component: MyLoanPage, meta: { title: 'Loan', role: 'borrower' } },
    // No name, email or search term is ever part of these addresses.
    { path: '/borrowers', name: 'borrowers', component: BorrowersPage, meta: { title: 'Borrowers', role: 'lender' } },
    {
      path: '/borrowers/new',
      name: 'borrower-add',
      component: AddBorrowerPage,
      meta: { title: 'Add borrower', role: 'lender' },
    },
    {
      path: '/borrowers/:id(\\d+)',
      name: 'borrower-detail',
      component: BorrowerPage,
      meta: { title: 'Borrower', role: 'lender' },
    },
    {
      path: '/borrowers/:id(\\d+)/loans/new',
      name: 'borrower-loan-new',
      component: NewLoanPage,
      meta: { title: 'New loan', role: 'lender' },
    },
    { path: '/loans', name: 'loans', component: LoansPage, meta: { title: 'Loans', role: 'lender' } },
    { path: '/loans/new', name: 'loan-new', component: NewLoanPage, meta: { title: 'New loan', role: 'lender' } },
    { path: '/loans/:id(\\d+)', name: 'loan-ledger', component: LoanPage, meta: { title: 'Loan', role: 'lender' } },
    { path: '/settings', name: 'settings', component: SettingsPage, meta: { title: 'Settings', role: 'lender' } },
    { path: '/:pathMatch(.*)*', name: 'not-found', component: NotFoundPage, meta: { title: 'Page not found' } },
  ],
  scrollBehavior: (_to, _from, savedPosition) => savedPosition ?? { top: 0 },
})

router.beforeEach(async (to) => {
  if (session.status !== 'ready') await loadSession()
  // Still not known: stay, and the frame shows the problem in place of the page.
  if (session.status !== 'ready') return true
  const name = redirectFor(String(to.name), session.user)
  return name ? { name, replace: true } : true
})

router.afterEach((to, from, failure) => {
  if (failure) return
  const denied = to.meta.role && session.user && session.user.role !== to.meta.role
  // The frame shows the load error in place of the page, so the title says that too.
  const title = session.status === 'error' ? 'Could not load' : denied ? 'No access' : to.meta.title
  document.title = documentTitle(title!)
  // After moving between pages, put focus on the new heading. Not on the first load.
  if (from !== START_LOCATION && to.path !== from.path) {
    void nextTick(() => document.querySelector('h1')?.focus({ preventScroll: true }))
  }
})
