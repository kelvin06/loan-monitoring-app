<!-- The lender's borrowers: found by name or email, a page at a time, with what each one owes. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { BorrowerListResponse } from '../../shared/api'
import { searchBorrowers } from '../api'
import { borrowerSearch, lastPage, listSummary, owed } from '../borrowerList'
import { SEARCH_MAX } from '../forms'
import { calendarDate } from '../format'
import { lostSession } from '../lostSession'
import { session } from '../session'

const router = useRouter()
const heading = useTemplateRef<HTMLElement>('heading')
const summary = useTemplateRef<HTMLElement>('summary')
const retryButton = useTemplateRef<HTMLButtonElement>('retryButton')

const owner = session.user && !session.user.mustChangePassword && session.user.role === 'lender' ? session.user.lenderCode : ''
const query = borrowerSearch(owner)

const typed = ref(query.search)
const searchError = ref('')
/** The answer on screen and the search it was for; null until there is one. */
const shown = ref<{ list: BorrowerListResponse; search: string } | null>(null)
const loading = ref(false)
const loadError = ref('')
let latest = 0
// A page that has been left says nothing: after a sign out, its "sign in again" is no news.
onUnmounted(() => latest++)

const list = computed(() => shown.value?.list ?? null)
// Nothing to search in only when the lender has nobody at all.
const searchable = computed(() => !!query.search || !list.value || list.value.total > 0)
const anyUnavailable = computed(() => !!list.value?.borrowers.some((row) => row.totalOwedCentavos === null))

/** Loads what `query` asks for. The rows on screen stay until the answer is in. */
async function load() {
  const call = ++latest
  const { search, page } = query
  // The error stays on screen while trying again, so that its button keeps the focus.
  loading.value = true
  const result = await searchBorrowers({ search, page })
  // A later call has taken over.
  if (call !== latest) return
  loading.value = false
  if (result.ok) {
    shown.value = { list: result.data, search }
    loadError.value = ''
  } else if (!(await lostSession(result, router))) {
    // Rows of another search or page would pass for the answer, so they go.
    shown.value = null
    loadError.value = result.message
  }
}

async function find() {
  const search = typed.value.trim()
  searchError.value = [...search].length > SEARCH_MAX ? 'Search for 254 characters or fewer.' : ''
  if (searchError.value) return document.getElementById('borrower-search')?.focus()
  query.search = search
  query.page = 1
  await load()
  await nextTick()
  // The button that had focus may be gone with the old results.
  if (loadError.value) retryButton.value?.focus()
}

async function showAll() {
  typed.value = ''
  await find()
  await nextTick()
  document.getElementById('borrower-search')?.focus()
}

async function turnTo(page: number) {
  if (loading.value) return
  query.page = page
  await load()
  await nextTick()
  // To the top of the new rows.
  if (loadError.value) return retryButton.value?.focus()
  summary.value?.focus({ preventScroll: true })
  window.scrollTo({ top: 0 })
}

async function retry() {
  if (loading.value) return
  await load()
  if (loadError.value) return
  // The button that had focus is gone.
  await nextTick()
  heading.value?.focus()
}

onMounted(load)
</script>

<template>
  <div class="head-row">
    <div class="head-title">
      <h1 ref="heading" tabindex="-1">Borrowers</h1>
    </div>
    <RouterLink class="btn primary" :to="{ name: 'borrower-add' }">Add borrower</RouterLink>
  </div>

  <div>
    <form v-if="searchable" class="search" role="search" novalidate @submit.prevent="find">
      <div class="field" :class="{ invalid: searchError }">
        <label for="borrower-search">Search by name or email</label>
        <div class="search-row">
          <div class="control">
            <input
              id="borrower-search"
              v-model="typed"
              type="search"
              name="borrower-search"
              autocomplete="off"
              spellcheck="false"
              :aria-invalid="searchError ? true : undefined"
              :aria-describedby="searchError ? 'borrower-search-error' : undefined"
            />
          </div>
          <button type="submit" class="btn">Search</button>
          <button v-if="query.search" type="button" class="btn" @click="showAll">Show all</button>
        </div>
        <p v-if="searchError" id="borrower-search-error" class="error" role="alert">{{ searchError }}</p>
      </div>
    </form>

    <!-- Always in the page, so that a new result is announced. -->
    <p ref="summary" class="list-summary small muted" role="status" tabindex="-1">
      <template v-if="shown && shown.list.total">{{ listSummary(shown.list, shown.search) }}</template>
      <span v-else-if="shown && shown.search" class="sr">{{ listSummary(shown.list, shown.search) }}</span>
    </p>

    <div v-if="loadError" class="note err narrow">
      <div role="alert">
        <h2>Could not load the borrowers</h2>
        <p>{{ loadError }}</p>
      </div>
      <button ref="retryButton" type="button" class="btn" :aria-disabled="loading" @click="retry">
        {{ loading ? 'Trying…' : 'Try again' }}
      </button>
    </div>
    <div v-else-if="!list" class="panel skel" aria-busy="true">
      <p class="muted" role="status">Loading borrowers…</p>
      <i></i><i></i><i></i><i></i>
    </div>
    <div v-else-if="!list.total && !shown!.search" class="panel empty narrow">
      <h2>No borrowers yet</h2>
      <p>Add a borrower to give them a sign-in. Their loans and what they owe show here.</p>
      <RouterLink class="btn" :to="{ name: 'borrower-add' }">Add the first borrower</RouterLink>
    </div>
    <div v-else-if="!list.total" class="panel empty narrow">
      <h2>No borrowers match</h2>
      <p class="break">
        Nothing matches “{{ shown!.search }}” in a name or email. Check the spelling, or search for part of it.
      </p>
      <button type="button" class="btn" @click="showAll">Show all borrowers</button>
    </div>
    <div v-else-if="!list.borrowers.length" class="panel empty narrow">
      <h2>No borrowers on this page</h2>
      <p>There are fewer pages now.</p>
      <button type="button" class="btn" @click="turnTo(lastPage(list))">Go to the last page</button>
    </div>
    <div v-else :aria-busy="loading">
      <div class="panel borrowers-wide">
        <table>
          <caption class="sr">Your borrowers</caption>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Mobile</th>
              <th scope="col">Email</th>
              <th scope="col" class="r">Loans</th>
              <th scope="col" class="r">Total owed</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in list.borrowers" :key="row.id">
              <th scope="row" class="break">
                <RouterLink class="name-link" :to="{ name: 'borrower-detail', params: { id: row.id } }">
                  {{ row.name }}
                </RouterLink>
              </th>
              <td class="num nowrap">{{ row.mobile }}</td>
              <td class="break">{{ row.email }}</td>
              <td class="r num">{{ row.loanCount }}</td>
              <td class="r num nowrap">
                <span :class="{ unavailable: row.totalOwedCentavos === null }">{{ owed(row.totalOwedCentavos) }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul class="panel rows borrowers-narrow" aria-label="Your borrowers">
        <li v-for="row in list.borrowers" :key="row.id">
          <RouterLink class="name-link strong break" :to="{ name: 'borrower-detail', params: { id: row.id } }">
            {{ row.name }}
          </RouterLink>
          <p class="small muted num">{{ row.mobile }}</p>
          <p class="small muted break">{{ row.email }}</p>
          <dl class="kv">
            <dt>Loans</dt>
            <dd class="num">{{ row.loanCount }}</dd>
            <dt>Total owed</dt>
            <dd class="num">
              <span :class="{ unavailable: row.totalOwedCentavos === null }">{{ owed(row.totalOwedCentavos) }}</span>
            </dd>
          </dl>
        </li>
      </ul>

      <nav v-if="list.total > list.pageSize" class="pager" aria-label="Pages of borrowers">
        <button
          type="button"
          class="btn"
          :disabled="list.page === 1"
          :aria-disabled="loading"
          @click="turnTo(list.page - 1)"
        >
          Previous
        </button>
        <span class="small muted num">Page {{ list.page }} of {{ lastPage(list) }}</span>
        <button
          type="button"
          class="btn"
          :disabled="list.page >= lastPage(list)"
          :aria-disabled="loading"
          @click="turnTo(list.page + 1)"
        >
          Next
        </button>
      </nav>

      <div class="table-notes small muted">
        <p>
          Total owed is on active loans as of {{ calendarDate(list.asOf) }} in Manila, with interest not yet due and
          penalties included.
        </p>
        <p v-if="anyUnavailable">
          Unavailable means one of that borrower's loans could not be calculated. It does not mean zero.
        </p>
      </div>
    </div>
  </div>
</template>
