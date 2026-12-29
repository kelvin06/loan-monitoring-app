<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { getHealth } from '../api'

type Health = { state: 'loading' } | { state: 'ok' } | { state: 'error'; message: string }

const health = ref<Health>({ state: 'loading' })

const view = computed(() => {
  const current = health.value
  if (current.state === 'ok') {
    return { tone: 'ok', title: 'Database is answering', text: 'The app can reach its database.', action: 'Check again' }
  }
  if (current.state === 'error') {
    return { tone: 'err', title: 'Database check failed', text: current.message, action: 'Try again' }
  }
  return { tone: '', title: 'Checking the database', text: 'Waiting for the server to answer.', action: 'Checking…' }
})

async function check() {
  health.value = { state: 'loading' }
  const result = await getHealth()
  health.value = result.ok ? { state: 'ok' } : { state: 'error', message: result.message }
}

// The button stays in place and focusable while a check runs, so keyboard focus is not lost.
function checkAgain() {
  if (health.value.state !== 'loading') void check()
}

onMounted(check)
</script>

<template>
  <div class="head">
    <h1 tabindex="-1">Home</h1>
    <p class="muted">Sign-in and lender pages are not built yet.</p>
  </div>
  <div class="note narrow" :class="view.tone">
    <div role="status">
      <h2>{{ view.title }}</h2>
      <p>{{ view.text }}</p>
    </div>
    <button type="button" class="btn" :aria-disabled="health.state === 'loading'" @click="checkAgain">
      {{ view.action }}
    </button>
  </div>
</template>
