<!-- The lender's and the borrower's home. Due and overdue payments, and the borrower's loans, are not built yet. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { LenderSelfResponse } from '../../shared/api'
import { HOME_TITLES } from '../access'
import { getLenderSelf } from '../api'
import { manilaDateTime } from '../format'
import { lostSession } from '../lostSession'
import { session } from '../session'

// Only a person with their own password gets this far; null for a moment while signing out.
const user = computed(() => (session.user && !session.user.mustChangePassword ? session.user : null))

const router = useRouter()
const heading = useTemplateRef<HTMLElement>('heading')

const self = ref<LenderSelfResponse['lender'] | null>(null)
const selfError = ref('')
const loading = ref(false)

async function loadSelf() {
  if (loading.value) return
  // The error stays on screen while trying again, so that its button keeps the focus.
  loading.value = true
  const result = await getLenderSelf()
  loading.value = false
  if (result.ok) {
    self.value = result.data.lender
    selfError.value = ''
  } else if (!(await lostSession(result, router))) selfError.value = result.message
}

async function retry() {
  await loadSelf()
  if (selfError.value) return
  // The button that had focus is gone.
  await nextTick()
  heading.value?.focus()
}

onMounted(() => {
  if (user.value?.role === 'lender') void loadSelf()
})
</script>

<template>
  <template v-if="user">
    <div class="head-row narrow">
      <div class="head-title">
        <h1 ref="heading" tabindex="-1">{{ HOME_TITLES[user.role] }}</h1>
        <p class="muted sub">
          <template v-if="user.role === 'lender'">{{ self?.name ?? user.lenderName }}</template>
          <template v-else-if="user.role === 'borrower'">{{ user.name }}, borrowing from {{ user.lenderName }}</template>
        </p>
      </div>
      <div v-if="user.role === 'lender'" class="row-actions">
        <RouterLink class="btn" :to="{ name: 'borrower-add' }">Add borrower</RouterLink>
        <RouterLink class="btn primary" :to="{ name: 'loan-new' }">New loan</RouterLink>
      </div>
    </div>

    <div v-if="user.role === 'lender'" class="panel narrow">
      <dl class="panel-pad code">
        <dt>Your lender code</dt>
        <dd class="code-value">{{ self?.code ?? user.lenderCode }}</dd>
        <dd class="muted">Your borrowers type this code, with their email and password, to sign in.</dd>
      </dl>
      <div class="panel-pad divided">
        <p class="small muted">Last password reset by the administrator</p>
        <template v-if="self">
          <template v-if="self.passwordResetAt !== null">
            <p class="strong">{{ manilaDateTime(self.passwordResetAt) }} (Manila time)</p>
            <p class="muted">If you did not ask for it, contact the app administrator.</p>
          </template>
          <p v-else class="strong">Never</p>
        </template>
        <div v-else-if="selfError" class="note err">
          <p role="alert">Could not load this. {{ selfError }}</p>
          <button type="button" class="btn" :aria-disabled="loading" @click="retry">
            {{ loading ? 'Trying…' : 'Try again' }}
          </button>
        </div>
        <p v-else class="muted" role="status">Loading…</p>
      </div>
    </div>

    <div class="panel empty narrow">
      <template v-if="user.role === 'lender'">
        <h2>Due and overdue payments are not shown here yet</h2>
        <p>
          They come in a later version, with recording payments. Until then, see
          <RouterLink :to="{ name: 'loans' }">your loans</RouterLink> for what is owed and what is next due.
        </p>
      </template>
      <template v-else-if="user.role === 'borrower'">
        <h2>Your loans are not shown here yet</h2>
        <p>For your balance and due dates, ask {{ user.lenderName }}.</p>
      </template>
    </div>
  </template>
</template>
