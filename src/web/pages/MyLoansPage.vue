<!-- The borrower's home: their own loans, latest release first. There is nothing to change here. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { MyLoanListItem, MyLoanListResponse } from '../../shared/api'
import { getMyLoans } from '../api'
import LoanBadges from '../components/LoanBadges.vue'
import { calendarDate, pesos } from '../format'
import { lostSession } from '../lostSession'
import { linkSuffix } from '../myLoanViews'

const router = useRouter()
const heading = useTemplateRef<HTMLElement>('heading')

const list = ref<MyLoanListResponse | null>(null)
const loading = ref(false)
const loadError = ref('')

const anyUnavailable = computed(() => !!list.value?.loans.some((row) => !row.figures))

let left = false
onUnmounted(() => (left = true))

async function load() {
  if (loading.value) return
  // The error stays on screen while trying again, so that its button keeps the focus.
  loading.value = true
  const result = await getMyLoans()
  // A page that has been left says nothing: after a sign out, its "sign in again" is no news.
  if (left) return
  loading.value = false
  if (result.ok) {
    list.value = result.data
    loadError.value = ''
  } else if (!(await lostSession(result, router))) loadError.value = result.message
}

async function retry() {
  await load()
  if (loadError.value) return
  // The button that had focus is gone.
  await nextTick()
  heading.value?.focus()
}

onMounted(load)

const ledgerOf = (row: MyLoanListItem) => ({ name: 'my-loan', params: { id: row.id } })
</script>

<template>
  <div class="head-row">
    <div class="head-title">
      <h1 ref="heading" tabindex="-1">My loans</h1>
      <p v-if="list?.loans.length" class="muted sub">Figures as of {{ calendarDate(list.asOf) }} in Manila</p>
    </div>
  </div>

  <div v-if="loadError" class="note err narrow">
    <div role="alert">
      <h2>Could not load your loans</h2>
      <p>{{ loadError }}</p>
    </div>
    <button type="button" class="btn" :aria-disabled="loading" @click="retry">
      {{ loading ? 'Trying…' : 'Try again' }}
    </button>
  </div>
  <div v-else-if="!list" class="panel skel" aria-busy="true">
    <p class="muted" role="status">Loading your loans…</p>
    <i></i><i></i><i></i><i></i>
  </div>
  <div v-else-if="!list.loans.length" class="panel empty narrow">
    <h2>No loans yet</h2>
    <p>When {{ list.lenderName }} adds a loan for you, its schedule and payments show here.</p>
  </div>
  <div v-else>
    <div class="panel loanlist-wide">
      <table class="figures">
        <caption class="sr">Your loans, latest release first</caption>
        <thead>
          <tr>
            <th scope="col">Lender</th>
            <th scope="col">Released</th>
            <th scope="col" class="r">Principal</th>
            <th scope="col" class="r">Total owed</th>
            <th scope="col">Next due</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in list.loans" :key="row.id">
            <th scope="row" class="break">
              <RouterLink class="name-link" :to="ledgerOf(row)">
                {{ list.lenderName }}<span class="sr">{{ linkSuffix(row) }}</span>
              </RouterLink>
            </th>
            <td class="nowrap">{{ calendarDate(row.releaseDate) }}</td>
            <td class="r num nowrap">{{ pesos(row.principalCentavos) }}</td>
            <template v-if="row.figures">
              <td class="r num nowrap">{{ pesos(row.figures.totalOwedCentavos) }}</td>
              <td class="nowrap">
                <template v-if="row.figures.nextDue">
                  {{ calendarDate(row.figures.nextDue.dueDate) }}
                  <span class="small muted num block">{{ pesos(row.figures.nextDue.amountCentavos) }}</span>
                </template>
                <span v-else class="muted">Nothing due</span>
              </td>
              <td><LoanBadges :figures="row.figures" /></td>
            </template>
            <td v-else colspan="3"><span class="unavailable">Figures unavailable</span></td>
          </tr>
        </tbody>
      </table>
    </div>
    <ul class="panel rows loanlist-narrow" aria-label="Your loans, latest release first">
      <li v-for="row in list.loans" :key="row.id">
        <div class="row-top">
          <RouterLink class="name-link strong break" :to="ledgerOf(row)">
            {{ list.lenderName }}<span class="sr">{{ linkSuffix(row) }}</span>
          </RouterLink>
          <LoanBadges :figures="row.figures" />
        </div>
        <dl class="kv">
          <template v-if="row.figures">
            <dt>Total owed</dt>
            <dd class="num">{{ pesos(row.figures.totalOwedCentavos) }}</dd>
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

    <div class="table-notes small muted">
      <p>Total owed includes interest not yet due and penalties. A cancelled loan owes nothing.</p>
      <p v-if="anyUnavailable">
        Figures unavailable means a loan could not be calculated. It does not mean zero. Ask {{ list.lenderName }} what
        is owed.
      </p>
    </div>
  </div>
</template>
