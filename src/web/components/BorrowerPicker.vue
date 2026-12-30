<!-- Finds one of the lender's borrowers, for a new loan. -->
<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { BorrowerListResponse } from '../../shared/api'
import { searchBorrowers } from '../api'
import { SEARCH_MAX } from '../forms'
import { lostSession } from '../lostSession'

const emit = defineEmits<{ pick: [borrower: { id: number; name: string }] }>()

const router = useRouter()
const input = useTemplateRef<HTMLInputElement>('input')
const typed = ref('')
const searchError = ref('')
const shown = ref<{ list: BorrowerListResponse; search: string } | null>(null)
const loading = ref(false)
const loadError = ref('')
let latest = 0
// A page that has been left says nothing: after a sign out, its "sign in again" is no news.
onUnmounted(() => latest++)

async function load(search: string) {
  const call = ++latest
  loading.value = true
  const result = await searchBorrowers({ search, page: 1 })
  // A later call has taken over.
  if (call !== latest) return
  loading.value = false
  if (result.ok) {
    shown.value = { list: result.data, search }
    loadError.value = ''
  } else if (!(await lostSession(result, router))) {
    shown.value = null
    loadError.value = result.message
  }
}

async function find() {
  const search = typed.value.trim()
  searchError.value = [...search].length > SEARCH_MAX ? 'Search for 254 characters or fewer.' : ''
  if (searchError.value) return input.value?.focus()
  await load(search)
}

async function retry() {
  if (loading.value) return
  await find()
  if (loadError.value) return
  // The button that had focus is gone.
  await nextTick()
  input.value?.focus()
}

onMounted(() => load(''))
</script>

<template>
  <section class="narrow" aria-labelledby="picker-title">
    <div class="section-head">
      <h2 id="picker-title">Choose the borrower</h2>
    </div>
    <form class="search" role="search" novalidate @submit.prevent="find">
      <div class="field" :class="{ invalid: searchError }">
        <label for="picker-search">Search by name or email</label>
        <div class="search-row">
          <div class="control">
            <input
              id="picker-search"
              ref="input"
              v-model="typed"
              type="search"
              name="picker-search"
              autocomplete="off"
              spellcheck="false"
              :aria-invalid="searchError ? true : undefined"
              :aria-describedby="searchError ? 'picker-search-error' : undefined"
            />
          </div>
          <button type="submit" class="btn">Search</button>
        </div>
        <p v-if="searchError" id="picker-search-error" class="error" role="alert">{{ searchError }}</p>
      </div>
    </form>

    <p class="list-summary small muted" role="status">
      <template v-if="shown && shown.list.total > shown.list.borrowers.length">
        Showing {{ shown.list.borrowers.length }} of {{ shown.list.total }}. Search to narrow the list.
      </template>
      <template v-else-if="shown && shown.search && shown.list.total">
        {{ shown.list.total === 1 ? '1 borrower matches' : `${shown.list.total} borrowers match` }}
      </template>
      <!-- The panel below says it on screen; this is what is announced. -->
      <span v-else-if="shown && shown.search" class="sr">No borrowers match.</span>
    </p>

    <div v-if="loadError" class="note err">
      <div role="alert">
        <h2>Could not load the borrowers</h2>
        <p>{{ loadError }}</p>
      </div>
      <button type="button" class="btn" :aria-disabled="loading" @click="retry">
        {{ loading ? 'Trying…' : 'Try again' }}
      </button>
    </div>
    <div v-else-if="!shown" class="panel skel" aria-busy="true">
      <p class="muted" role="status">Loading borrowers…</p>
      <i></i><i></i><i></i>
    </div>
    <div v-else-if="!shown.list.total && !shown.search" class="panel empty">
      <h2>No borrowers yet</h2>
      <p>Add a borrower before you create their first loan.</p>
      <RouterLink class="btn" :to="{ name: 'borrower-add' }">Add borrower</RouterLink>
    </div>
    <div v-else-if="!shown.list.total" class="panel empty">
      <p class="break">Nothing matches “{{ shown.search }}” in a name or email. Check the spelling, or search for part of it.</p>
    </div>
    <ul v-else class="panel rows picker" aria-label="Borrowers">
      <li v-for="row in shown.list.borrowers" :key="row.id">
        <button type="button" class="pick" @click="emit('pick', { id: row.id, name: row.name })">
          <span class="strong break">{{ row.name }}</span>
          <span class="small muted break">{{ row.email }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>
