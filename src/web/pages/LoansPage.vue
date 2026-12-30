<!-- The lender's loans: latest release first, found by borrower, filtered by status, a page at a time. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { LoanListItem, LoanListResponse, LoanStatus } from '../../shared/api'
import { searchLoans } from '../api'
import LoanBadges from '../components/LoanBadges.vue'
import { SEARCH_MAX } from '../forms'
import { calendarDate, pesos } from '../format'
import { loanListSummary, loanSearch, pageCount, STATUS_FILTERS } from '../loanViews'
import { lostSession } from '../lostSession'
import { session } from '../session'

const router = useRouter()
const heading = useTemplateRef<HTMLElement>('heading')
const summary = useTemplateRef<HTMLElement>('summary')
const retryButton = useTemplateRef<HTMLButtonElement>('retryButton')

const owner = session.user && !session.user.mustChangePassword && session.user.role === 'lender' ? session.user.lenderCode : ''
const query = loanSearch(owner)

const typed = ref(query.search)
const status = ref(query.status)
const searchError = ref('')
/** The answer on screen and what it was asked for; null until there is one. */
const shown = ref<{ list: LoanListResponse; search: string; status: LoanStatus | '' } | null>(null)
const loading = ref(false)
const loadError = ref('')
let latest = 0
// A page that has been left says nothing: after a sign out, its "sign in again" is no news.
onUnmounted(() => latest++)

const list = computed(() => shown.value?.list ?? null)
const unfiltered = computed(() => !!shown.value && !shown.value.search && !shown.value.status)
const noneAtAll = computed(() => unfiltered.value && !list.value!.total)
const anyUnavailable = computed(() => !!list.value?.loans.some((row) => !row.figures))

/** Loads what `query` asks for. The rows on screen stay until the answer is in. */
async function load() {
  const call = ++latest
  const asked = { search: query.search, status: query.status, page: query.page }
  // The error stays on screen while trying again, so that its button keeps the focus.
  loading.value = true
  const result = await searchLoans(asked)
  // A later call has taken over.
  if (call !== latest) return
  loading.value = false
  if (result.ok) {
    shown.value = { list: result.data, search: asked.search, status: asked.status }
    loadError.value = ''
  } else if (!(await lostSession(result, router))) {
    // Rows of another search or page would pass for the answer, so they go.
    shown.value = null
    loadError.value = result.message
  }
}

/** The search box and the filter count together; either starts again from the first page. */
async function find() {
  const search = typed.value.trim()
  searchError.value = [...search].length > SEARCH_MAX ? 'Search for 254 characters or fewer.' : ''
  if (searchError.value) return document.getElementById('loan-search')?.focus()
  query.search = search
  query.status = status.value
  query.page = 1
  await load()
}

async function filter(value: LoanStatus | '') {
  status.value = value
  await find()
}

async function submit() {
  await find()
  await nextTick()
  if (loadError.value) retryButton.value?.focus()
}

async function showAll() {
  typed.value = ''
  status.value = ''
  await find()
  await nextTick()
  document.getElementById('loan-search')?.focus()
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

/** Tells apart two loans of one borrower for someone hearing the links. */
const released = (row: LoanListItem) => `, loan released ${calendarDate(row.releaseDate)}`
</script>

<template>
  <div class="head-row">
    <div class="head-title">
      <h1 ref="heading" tabindex="-1">Loans</h1>
      <p v-if="list && list.total" class="muted sub">Figures as of {{ calendarDate(list.asOf) }} in Manila</p>
    </div>
    <RouterLink class="btn primary" :to="{ name: 'loan-new' }">New loan</RouterLink>
  </div>

  <div>
    <div v-if="!noneAtAll" class="toolbar">
      <form class="search" role="search" novalidate @submit.prevent="submit">
        <div class="field" :class="{ invalid: searchError }">
          <label for="loan-search">Search by borrower name or email</label>
          <div class="search-row">
            <div class="control">
              <input
                id="loan-search"
                v-model="typed"
                type="search"
                name="loan-search"
                autocomplete="off"
                spellcheck="false"
                :aria-invalid="searchError ? true : undefined"
                :aria-describedby="searchError ? 'loan-search-error' : undefined"
              />
            </div>
            <button type="submit" class="btn">Search</button>
          </div>
          <p v-if="searchError" id="loan-search-error" class="error" role="alert">{{ searchError }}</p>
        </div>
      </form>
      <div class="filter" role="group" aria-label="Status">
        <button
          v-for="option in STATUS_FILTERS"
          :key="option.value"
          type="button"
          :aria-pressed="status === option.value"
          @click="filter(option.value)"
        >
          {{ option.label }}
        </button>
      </div>
    </div>

    <!-- Always in the page, so that a new result is announced. -->
    <p ref="summary" class="list-summary small muted" role="status" tabindex="-1">
      <template v-if="shown && shown.list.total">{{ loanListSummary(shown.list, shown) }}</template>
      <span v-else-if="shown && !noneAtAll" class="sr">{{ loanListSummary(shown.list, shown) }}</span>
    </p>

    <div v-if="loadError" class="note err narrow">
      <div role="alert">
        <h2>Could not load the loans</h2>
        <p>{{ loadError }}</p>
      </div>
      <button ref="retryButton" type="button" class="btn" :aria-disabled="loading" @click="retry">
        {{ loading ? 'Trying…' : 'Try again' }}
      </button>
    </div>
    <div v-else-if="!list" class="panel skel" aria-busy="true">
      <p class="muted" role="status">Loading loans…</p>
      <i></i><i></i><i></i><i></i>
    </div>
    <div v-else-if="noneAtAll" class="panel empty narrow">
      <h2>No loans yet</h2>
      <p>Create a loan for one of your borrowers. You see the full schedule before you save it.</p>
      <RouterLink class="btn" :to="{ name: 'loan-new' }">Create the first loan</RouterLink>
    </div>
    <div v-else-if="!list.total" class="panel empty narrow">
      <h2>No loans match</h2>
      <p class="break">{{ loanListSummary(list, shown!) }} Loans with unavailable figures are listed only under All.</p>
      <button type="button" class="btn" @click="showAll">Show all loans</button>
    </div>
    <div v-else-if="!list.loans.length" class="panel empty narrow">
      <h2>No loans on this page</h2>
      <p>There are fewer pages now.</p>
      <button type="button" class="btn" @click="turnTo(pageCount(list))">Go to the last page</button>
    </div>
    <div v-else :aria-busy="loading">
      <div class="panel loanlist-wide">
        <table class="figures">
          <caption class="sr">Your loans, latest release first</caption>
          <thead>
            <tr>
              <th scope="col">Borrower</th>
              <th scope="col">Released</th>
              <th scope="col" class="r">Principal</th>
              <th scope="col" class="r">Total owed</th>
              <th scope="col" class="r">Overdue</th>
              <th scope="col">Next due</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in list.loans" :key="row.id">
              <th scope="row" class="break">
                <RouterLink class="name-link" :to="{ name: 'loan-ledger', params: { id: row.id } }">
                  {{ row.borrowerName }}<span class="sr">{{ released(row) }}</span>
                </RouterLink>
              </th>
              <td class="nowrap">{{ calendarDate(row.releaseDate) }}</td>
              <td class="r num nowrap">{{ pesos(row.principalCentavos) }}</td>
              <template v-if="row.figures">
                <td class="r num nowrap">{{ pesos(row.figures.totalOwedCentavos) }}</td>
                <td class="r num nowrap" :class="{ 'is-over': row.figures.overdueCentavos > 0 }">
                  {{ pesos(row.figures.overdueCentavos) }}
                </td>
                <td class="nowrap">
                  <template v-if="row.figures.nextDue">
                    {{ calendarDate(row.figures.nextDue.dueDate) }}
                    <span class="small muted num block">{{ pesos(row.figures.nextDue.amountCentavos) }}</span>
                  </template>
                  <span v-else class="muted">Nothing due</span>
                </td>
                <td><LoanBadges :figures="row.figures" /></td>
              </template>
              <td v-else colspan="4"><span class="unavailable">Figures unavailable</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul class="panel rows loanlist-narrow" aria-label="Your loans, latest release first">
        <li v-for="row in list.loans" :key="row.id">
          <div class="row-top">
            <RouterLink class="name-link strong break" :to="{ name: 'loan-ledger', params: { id: row.id } }">
              {{ row.borrowerName }}<span class="sr">{{ released(row) }}</span>
            </RouterLink>
            <LoanBadges :figures="row.figures" />
          </div>
          <dl class="kv">
            <template v-if="row.figures">
              <dt>Total owed</dt>
              <dd class="num">{{ pesos(row.figures.totalOwedCentavos) }}</dd>
              <dt>Overdue</dt>
              <dd class="num" :class="{ 'is-over': row.figures.overdueCentavos > 0 }">
                {{ pesos(row.figures.overdueCentavos) }}
              </dd>
              <dt>Next due</dt>
              <dd v-if="row.figures.nextDue" class="num">
                {{ pesos(row.figures.nextDue.amountCentavos) }} on {{ calendarDate(row.figures.nextDue.dueDate) }}
              </dd>
              <dd v-else>Nothing due</dd>
            </template>
            <template v-else>
              <dt>Figures</dt>
              <dd><span class="unavailable">Unavailable</span></dd>
            </template>
            <dt>Principal</dt>
            <dd class="num">{{ pesos(row.principalCentavos) }}</dd>
            <dt>Released</dt>
            <dd>{{ calendarDate(row.releaseDate) }}</dd>
          </dl>
        </li>
      </ul>

      <nav v-if="list.total > list.pageSize" class="pager" aria-label="Pages of loans">
        <button
          type="button"
          class="btn"
          :disabled="list.page === 1"
          :aria-disabled="loading"
          @click="turnTo(list.page - 1)"
        >
          Previous
        </button>
        <span class="small muted num">Page {{ list.page }} of {{ pageCount(list) }}</span>
        <button
          type="button"
          class="btn"
          :disabled="list.page >= pageCount(list)"
          :aria-disabled="loading"
          @click="turnTo(list.page + 1)"
        >
          Next
        </button>
      </nav>

      <div class="table-notes small muted">
        <p>Total owed includes interest not yet due and penalties. A cancelled loan owes nothing.</p>
        <p v-if="anyUnavailable">
          Figures unavailable means a loan could not be calculated. It does not mean zero, and such a loan is listed only
          under All.
        </p>
      </div>
    </div>
  </div>
</template>
