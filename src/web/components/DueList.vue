<!--
  The lender's instalments due today and overdue, oldest first, as of today in Manila. Loans that
  cannot be calculated are named, so that their absence does not read as nothing owed.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { DueListResponse } from '../../shared/api'
import { getDueList } from '../api'
import { dueSections } from '../dueList'
import { calendarDate, pesos } from '../format'
import { INSTALMENT_BADGES } from '../loanViews'
import { lostSession } from '../lostSession'

const router = useRouter()
const list = useTemplateRef<HTMLElement>('list')

const due = ref<DueListResponse | null>(null)
const loadError = ref('')
const loading = ref(false)
const sections = computed(() => (due.value ? dueSections(due.value) : []))

let left = false
onUnmounted(() => (left = true))

async function load() {
  if (loading.value) return
  // The error stays on screen while trying again, so that its button keeps the focus.
  loading.value = true
  const result = await getDueList()
  // A page that has been left says nothing: after a sign out, its "sign in again" is no news.
  if (left) return
  loading.value = false
  if (result.ok) {
    due.value = result.data
    loadError.value = ''
  } else if (!(await lostSession(result, router))) loadError.value = result.message
}

async function retry() {
  await load()
  if (loadError.value) return
  // The button that had focus is gone.
  await nextTick()
  list.value?.focus()
}

onMounted(load)
</script>

<template>
  <div v-if="loadError && !due" class="note err narrow">
    <div role="alert">
      <h2>Could not load what is due</h2>
      <p>{{ loadError }}</p>
    </div>
    <button type="button" class="btn" :aria-disabled="loading" @click="retry">
      {{ loading ? 'Trying…' : 'Try again' }}
    </button>
  </div>
  <div v-else-if="!due" class="panel skel" aria-busy="true">
    <p class="muted" role="status">Loading what is due…</p>
    <i></i><i></i><i></i>
  </div>
  <div v-else ref="list" class="stack due" tabindex="-1">
    <div v-if="due.uncalculated.length" class="note warn">
      <p class="strong">
        {{ due.uncalculated.length === 1 ? '1 loan' : `${due.uncalculated.length} loans` }} cannot be calculated
      </p>
      <p>Not in the lists or totals here. That does not mean nothing is owed. Check:</p>
      <ul class="plain">
        <li v-for="loan in due.uncalculated" :key="loan.loanId">
          <RouterLink class="name-link break" :to="{ name: 'loan-ledger', params: { id: loan.loanId } }">
            {{ loan.borrowerName }}<span class="sr">, loan {{ loan.loanId }}</span>
          </RouterLink>
        </li>
      </ul>
    </div>

    <div class="due-cols">
      <section v-for="section in sections" :key="section.status" :aria-labelledby="`due-${section.status}`">
        <div class="section-head">
          <h2 :id="`due-${section.status}`">
            {{ section.title }} <span class="muted num">({{ section.rows.length }})</span>
          </h2>
          <p v-if="section.rows.length" class="num" :class="{ 'is-over': section.status === 'overdue' }">
            <span class="sr">Total </span><strong>{{ pesos(section.totalCentavos) }}</strong>
          </p>
        </div>
        <ul v-if="section.rows.length" class="panel rows">
          <li v-for="row in section.rows" :key="`${row.loanId}-${row.number}`">
            <div class="row-top">
              <RouterLink class="name-link" :to="{ name: 'loan-ledger', params: { id: row.loanId } }">
                {{ row.borrowerName }}<span class="sr">, loan {{ row.loanId }}, instalment {{ row.number }}</span>
              </RouterLink>
              <strong class="num nowrap">{{ pesos(row.unpaidCentavos) }}</strong>
            </div>
            <p class="small muted">Loan of {{ pesos(row.principalCentavos) }}, released {{ calendarDate(row.releaseDate) }}</p>
            <div class="row-top small muted">
              <span>Instalment {{ row.number }} of {{ row.instalmentCount }}, due {{ calendarDate(row.dueDate) }}</span>
              <span class="badge" :class="INSTALMENT_BADGES[row.status].style">
                {{ INSTALMENT_BADGES[row.status].text }}
              </span>
            </div>
            <p v-if="row.unpaidPenaltyCentavos" class="small muted num">
              Includes {{ pesos(row.unpaidPenaltyCentavos) }} penalty
            </p>
          </li>
        </ul>
        <div v-else class="panel empty">
          <p>{{ section.none }}</p>
        </div>
      </section>
    </div>
    <p class="table-notes small muted">
      As of {{ calendarDate(due.asOf) }} in Manila. Amounts are what is still unpaid on each instalment, penalties
      included.
    </p>
  </div>
</template>
