<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { signOut } from './api'
import { mayLeave } from './leaveGuard'
import NoAccessPage from './pages/NoAccessPage.vue'
import { loadSession, session, signedOut } from './session'

const route = useRoute()
const router = useRouter()

const who = computed(() => {
  const user = session.user
  if (!user || user.mustChangePassword) return ''
  if (user.role === 'admin') return 'Administrator'
  return user.role === 'lender' ? user.lenderName : user.name
})

// Lenders and borrowers have pages to go between; an admin has one.
const lenderNav = computed(() => session.user?.role === 'lender' && !session.user.mustChangePassword)
const borrowerNav = computed(() => session.user?.role === 'borrower' && !session.user.mustChangePassword)
/** `page` on the page itself, `true` on a page under it. */
const current = (name: string, under: string) =>
  route.name === name ? 'page' : route.path.startsWith(under) ? 'true' : undefined

const denied = computed(() => !!route.meta.role && !!session.user && session.user.role !== route.meta.role)

const signingOut = ref(false)
const signOutError = ref('')
watch(() => route.path, () => (signOutError.value = ''))

async function leave() {
  if (signingOut.value) return
  // A page with unsaved changes asks first.
  if (!(await mayLeave())) return
  signingOut.value = true
  signOutError.value = ''
  const result = await signOut()
  signingOut.value = false
  // The cookie cannot be removed from here, so only the server's answer counts as signed out.
  if (!result.ok) {
    signOutError.value = `Could not sign out, so you are still signed in. ${result.message}`
    return
  }
  signedOut()
  await router.replace({ name: 'sign-in' })
}

async function retry() {
  if (session.checking) return
  await loadSession()
  // Run the access check again for the address that is open.
  if (session.status !== 'ready') return
  await router.replace({ path: route.fullPath, force: true })
  // The button that had focus is gone.
  await nextTick()
  document.querySelector('h1')?.focus()
}

// A plain "#main" link would add a history entry, so the focus is moved by hand.
function skipToContent() {
  document.querySelector('h1')?.focus()
}
</script>

<template>
  <a class="skip" href="#main" @click.prevent="skipToContent">Skip to content</a>
  <header class="top">
    <div class="top-in">
      <RouterLink class="brand" to="/">Loan App</RouterLink>
      <nav v-if="lenderNav" class="nav" aria-label="Main">
        <RouterLink :to="{ name: 'lender' }" :aria-current="current('lender', '/home')">Home</RouterLink>
        <RouterLink :to="{ name: 'borrowers' }" :aria-current="current('borrowers', '/borrowers')">Borrowers</RouterLink>
        <RouterLink :to="{ name: 'loans' }" :aria-current="current('loans', '/loans')">Loans</RouterLink>
        <RouterLink :to="{ name: 'settings' }" :aria-current="current('settings', '/settings')">Settings</RouterLink>
      </nav>
      <nav v-else-if="borrowerNav" class="nav" aria-label="Main">
        <RouterLink :to="{ name: 'borrower' }" :aria-current="current('borrower', '/my/')">My loans</RouterLink>
      </nav>
      <div v-if="session.user" class="who">
        <span v-if="who" class="who-name">{{ who }}</span>
        <RouterLink v-if="!session.user.mustChangePassword" class="link" :to="{ name: 'change-password' }">
          Change password
        </RouterLink>
        <button type="button" class="link" :aria-disabled="signingOut" @click="leave">
          {{ signingOut ? 'Signing out…' : 'Sign out' }}
        </button>
      </div>
    </div>
  </header>
  <main id="main" class="stack">
    <div v-if="signOutError" class="note err" role="alert">{{ signOutError }}</div>

    <p v-if="session.status === 'loading'" class="signin muted" role="status">Loading…</p>
    <div v-else-if="session.status === 'error'" class="signin stack">
      <h1 tabindex="-1">Loan App could not load</h1>
      <div class="note err">
        <p role="alert">{{ session.error }}</p>
        <button type="button" class="btn" :aria-disabled="session.checking" @click="retry">
          {{ session.checking ? 'Trying…' : 'Try again' }}
        </button>
      </div>
    </div>
    <NoAccessPage v-else-if="denied" />
    <!-- Keyed by the path, so that going from one borrower to another starts the page afresh. -->
    <RouterView v-else v-slot="{ Component }">
      <component :is="Component" :key="route.path" />
    </RouterView>
  </main>
  <div class="toast-wrap" role="status">
    <p v-if="session.toast" class="toast">{{ session.toast }}</p>
  </div>
</template>
