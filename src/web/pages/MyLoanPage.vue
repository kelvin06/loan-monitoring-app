<!--
  One of the borrower's own loans, to read only: what is owed, the schedule, the payments and the
  terms. It is the lender's ledger without any action on it.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { MyLoanLedgerResponse } from '../../shared/api'
import { getMyLoan } from '../api'
import LedgerEntryItem from '../components/LedgerEntryItem.vue'
import LedgerSchedule from '../components/LedgerSchedule.vue'
import LedgerStanding from '../components/LedgerStanding.vue'
import LedgerSummary from '../components/LedgerSummary.vue'
import LoanBadges from '../components/LoanBadges.vue'
import LoanTerms from '../components/LoanTerms.vue'
import { calendarDate, documentTitle, pesos } from '../format'
import { lostSession } from '../lostSession'
import { noPaymentsText, paymentShares, paymentsNewestFirst } from '../myLoanViews'

const router = useRouter()
// The router view is keyed by the path, so this page only ever shows the one loan.
const id = Number(useRoute().params.id)
const heading = useTemplateRef<HTMLElement>('heading')

const ledger = ref<MyLoanLedgerResponse | null>(null)
const loading = ref(false)
const loadError = ref('')
const notFound = ref(false)

const loan = computed(() => ledger.value?.loan ?? null)
const figures = computed(() => ledger.value?.figures ?? null)
const cancelled = computed(() => !!ledger.value?.cancelDate)
/** Amounts owed are shown only when they can be calculated and the loan is not cancelled. */
const owing = computed(() => (cancelled.value ? null : figures.value))
const payments = computed(() => paymentsNewestFirst(ledger.value?.payments ?? []))
const title = computed(() =>
  ledger.value ? `Loan from ${ledger.value.lenderName}` : notFound.value ? 'Loan not found' : 'Loan',
)

let left = false
onUnmounted(() => (left = true))

async function load() {
  if (loading.value) return
  // The error stays on screen while trying again, so that its button keeps the focus.
  loading.value = true
  const result = await getMyLoan(id)
  // A page that has been left says nothing: after a sign out, its "sign in again" is no news.
  if (left) return
  loading.value = false
  if (result.ok) {
    ledger.value = result.data
    loadError.value = ''
  } else if (result.code === 'not_found') {
    notFound.value = true
    loadError.value = ''
    // The router titled the tab before this was known.
    document.title = documentTitle('Loan not found')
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
</script>

<template>
  <div class="head-row">
    <div class="head-title">
      <p class="crumb"><RouterLink :to="{ name: 'borrower' }">My loans</RouterLink></p>
      <h1 ref="heading" class="break" tabindex="-1">{{ title }}</h1>
      <p v-if="loan" class="muted sub">
        Principal {{ pesos(loan.principalCentavos) }}. Released {{ calendarDate(loan.releaseDate) }}.
        <LoanBadges :figures="figures" />
      </p>
    </div>
  </div>

  <div v-if="notFound" class="panel empty narrow">
    <p>There is no loan of yours at this address. Find it in your list.</p>
    <RouterLink class="btn" :to="{ name: 'borrower' }">Back to My loans</RouterLink>
  </div>
  <div v-else-if="loadError" class="note err narrow">
    <div role="alert">
      <h2>Could not load this loan</h2>
      <p>{{ loadError }}</p>
    </div>
    <button type="button" class="btn" :aria-disabled="loading" @click="retry">
      {{ loading ? 'Trying…' : 'Try again' }}
    </button>
  </div>
  <div v-else-if="!ledger || !loan" class="panel skel" aria-busy="true">
    <p class="muted" role="status">Loading this loan…</p>
    <i></i><i></i><i></i><i></i><i></i>
  </div>
  <template v-else>
    <div v-if="ledger.cancelDate" class="note warn">
      <p>
        <strong>Cancelled on {{ calendarDate(ledger.cancelDate) }}.</strong> Nothing is owed and no payments can be made.
      </p>
    </div>
    <LedgerStanding :figures="figures" />

    <LedgerSummary v-if="owing" :owing="owing" :as-of="ledger.asOf" />
    <!-- With no summary, the as-of date still has to be said. -->
    <p v-else class="small muted">As of {{ calendarDate(ledger.asOf) }} in Manila.</p>

    <LedgerSchedule
      :instalments="ledger.instalments"
      :principal-centavos="loan.principalCentavos"
      :total-interest-centavos="loan.totalInterestCentavos"
      :owing="owing"
      :as-of="ledger.asOf"
      :cancelled="cancelled"
    />

    <div class="cols loan-cols">
      <section aria-labelledby="history-title">
        <div class="section-head"><h2 id="history-title">Payments</h2></div>
        <div v-if="!payments.length" class="panel empty">
          <p>{{ noPaymentsText(figures) }}</p>
        </div>
        <ul v-else class="panel rows" aria-label="Payments on this loan, latest first">
          <LedgerEntryItem
            v-for="payment in payments"
            :key="payment.key"
            title="Payment"
            :date="payment.date"
            :cash-centavos="payment.cashCentavos"
            :undone="payment.undone"
            :shares="paymentShares(payment)"
          />
        </ul>
        <p class="table-notes small muted">If something looks wrong, contact {{ ledger.lenderName }}.</p>
      </section>

      <LoanTerms :loan="loan" />
    </div>
  </template>
</template>
