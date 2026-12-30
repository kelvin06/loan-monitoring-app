<!-- One home per role. Placeholders until lenders, borrowers and loans are built. -->
<script setup lang="ts">
import { computed } from 'vue'
import { HOME_TITLES } from '../access'
import { session } from '../session'

// Only a person with their own password gets this far; null for a moment while signing out.
const user = computed(() => (session.user && !session.user.mustChangePassword ? session.user : null))
</script>

<template>
  <template v-if="user">
    <div class="head">
      <h1 tabindex="-1">{{ HOME_TITLES[user.role] }}</h1>
      <p class="muted sub">
        <template v-if="user.role === 'admin'">Signed in as {{ user.email }}</template>
        <template v-else-if="user.role === 'lender'">{{ user.lenderName }}</template>
        <template v-else>{{ user.name }}, borrowing from {{ user.lenderName }}</template>
      </p>
    </div>

    <dl v-if="user.role === 'lender'" class="panel panel-pad narrow code">
      <dt>Your lender code</dt>
      <dd class="code-value">{{ user.lenderCode }}</dd>
      <dd class="muted">Your borrowers type this code, with their email and password, to sign in.</dd>
    </dl>

    <div class="panel empty narrow">
      <template v-if="user.role === 'admin'">
        <h2>Lender accounts are not built yet</h2>
        <p>Adding, suspending and reactivating lenders comes in a later version.</p>
      </template>
      <template v-else-if="user.role === 'lender'">
        <h2>Borrowers and loans are not built yet</h2>
        <p>Adding borrowers, creating loans and recording payments come in a later version.</p>
      </template>
      <template v-else>
        <h2>Your loans are not shown here yet</h2>
        <p>For your balance and due dates, ask {{ user.lenderName }}.</p>
      </template>
    </div>
  </template>
</template>
