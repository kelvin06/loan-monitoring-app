<!--
  One loan: what is owed, the schedule, what has been entered and the terms. Payments are recorded on
  the oldest unpaid instalment, the latest one can be undone, and a wrong loan is cancelled here.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { LedgerEntry, LedgerShare, LoanLedgerResponse } from '../../shared/api'
import { getLoan } from '../api'
import CancelLoanDialog from '../components/CancelLoanDialog.vue'
import DiscardDialog from '../components/DiscardDialog.vue'
import EntryDialog from '../components/EntryDialog.vue'
import LedgerEntryItem from '../components/LedgerEntryItem.vue'
import LedgerSchedule from '../components/LedgerSchedule.vue'
import LedgerStanding from '../components/LedgerStanding.vue'
import LedgerSummary from '../components/LedgerSummary.vue'
import LoanBadges from '../components/LoanBadges.vue'
import LoanTerms from '../components/LoanTerms.vue'
import PayControls from '../components/PayControls.vue'
import {
  amountError,
  canUndo,
  outcomeNote,
  payRow,
  wasRecorded,
  type EntryKind,
  type Outcome,
  type Unanswered,
} from '../entryForm'
import { calendarDate, documentTitle, pesos } from '../format'
import { askBeforeLeaving, keepPageWhile } from '../leaveGuard'
import { entryTitle, reversalText } from '../loanViews'
import { lostSession } from '../lostSession'
import { showToast } from '../session'

const router = useRouter()
// The router view is keyed by the path, so this page only ever shows the one loan.
const id = Number(useRoute().params.id)
const heading = useTemplateRef<HTMLElement>('heading')
const historyHeading = useTemplateRef<HTMLElement>('historyHeading')
const writeNote = useTemplateRef<HTMLElement>('writeNote')

const ledger = ref<LoanLedgerResponse | null>(null)
const loading = ref(false)
const loadError = ref('')
const notFound = ref(false)
/** Set while a cancel is being asked for. One request key per confirmation, resent on retry. */
const cancelForm = ref<{ reason: string; requestKey: string } | null>(null)
const cancelling = ref(false)
/** The amount typed on the oldest unpaid instalment, and what is wrong with it. */
const rowAmount = ref('')
const rowError = ref('')
watch(rowAmount, () => (rowError.value = ''))
/**
 * Set while a payment or an undo is being confirmed. One request key per opening, so that trying again
 * after a lost answer cannot record it twice.
 */
const entryForm = ref<{
  kind: EntryKind
  marked: boolean
  target: LedgerEntry | null
  date: string
  /** The date the dialog opened with. */
  openedOn: string
  requestKey: string
} | null>(null)
const recording = ref(false)
/** A write that got no answer, until the loan has been read again and shows what became of it. */
let unanswered: Unanswered | null = null
/** What to say about such a write. */
const report = ref<{ style: string; text: string; retry: boolean } | null>(null)
let checking = false
/** A dialog was asked to close with something typed or changed in it. */
const closing = ref(false)
let opener: HTMLElement | null = null
let latest = 0
// A page that has been left says nothing: after a sign out, its "sign in again" is no news.
onUnmounted(() => latest++)

const payNumber = computed(() => (ledger.value ? payRow(ledger.value) : null))
const reasonTyped = () => !!cancelForm.value?.reason.trim()
const dateChanged = () => !!entryForm.value && entryForm.value.date !== entryForm.value.openedOn
/** What closing the open dialog would lose. The amount stays on its row. */
const lostByClosing = () => reasonTyped() || dateChanged()
/** What leaving the page would lose. */
const lostByLeaving = () => lostByClosing() || (payNumber.value !== null && !!rowAmount.value.trim())
const saving = () => cancelling.value || recording.value
const dialogOpen = () => !!cancelForm.value || !!entryForm.value

keepPageWhile(saving)
const { asking, keep, discard } = askBeforeLeaving(lostByLeaving, saving)

const loan = computed(() => ledger.value?.loan ?? null)
const figures = computed(() => ledger.value?.figures ?? null)
const cancelled = computed(() => !!ledger.value?.cancellation)
/** Amounts owed are shown only when they can be calculated and the loan is not cancelled. */
const owing = computed(() => (cancelled.value ? null : figures.value))
const newestFirst = computed(() => [...(ledger.value?.entries ?? [])].reverse())
const title = computed(() => loan.value?.borrower.name ?? (notFound.value ? 'Loan not found' : 'Loan'))

/** `quiet` refreshes what is on screen, and leaves it there if that fails. */
async function load(quiet = false) {
  const call = ++latest
  // The error stays on screen while trying again, so that its button keeps the focus.
  if (!quiet) loading.value = true
  const result = await getLoan(id)
  // A later call has taken over.
  if (call !== latest) return
  loading.value = false
  if (result.ok) {
    ledger.value = result.data
    loadError.value = ''
    await settle(result.data)
    await nextTick()
    // A refresh can take away a button after its dialog has given focus back to it.
    if (quiet && !dialogOpen() && document.activeElement === document.body) heading.value?.focus()
    return
  }
  // A refresh behind an open dialog must not move the person away from what it says.
  if (quiet && dialogOpen()) return
  if (result.code === 'not_found') {
    notFound.value = true
    document.title = documentTitle('Loan not found')
    ledger.value = null
    loadError.value = ''
  } else if (!(await lostSession(result, router)) && !ledger.value) loadError.value = result.message
}

async function retry() {
  if (loading.value) return
  await load()
  if (loadError.value) return
  // The button that had focus is gone.
  await nextTick()
  heading.value?.focus()
}

onMounted(() => load())

function askCancel(event: Event) {
  opener = event.currentTarget as HTMLElement
  cancelForm.value = { reason: '', requestKey: crypto.randomUUID() }
}

/** The values last sent, against the entries the page had before the first try. */
function noAnswer(write: Unanswered) {
  unanswered = { ...write, before: unanswered?.before ?? write.before }
}

async function tell(write: Unanswered, outcome: Outcome) {
  report.value = { ...outcomeNote(write, outcome), retry: outcome === 'unknown' }
  await nextTick()
  writeNote.value?.focus()
}

/** The loan was just read: does it have the write that got no answer? */
async function settle(fresh: LoanLedgerResponse) {
  if (!unanswered || recording.value) return
  const recorded = wasRecorded(unanswered, fresh)
  // While its dialog is open, trying again there is safe, so only a saved one is news.
  if (!recorded && entryForm.value) return
  const write = unanswered
  unanswered = null
  if (recorded) {
    if (write.typed) rowAmount.value = ''
    entryForm.value = null
    closing.value = false
  }
  await tell(write, recorded ? 'recorded' : 'missing')
}

/** Reads the loan to find out. Nothing new is entered until that has worked. */
async function check() {
  if (checking || !unanswered) return
  checking = true
  await tell(unanswered, 'checking')
  await load(true)
  checking = false
  if (unanswered) await tell(unanswered, 'unknown')
}

function openEntry(kind: EntryKind, marked: boolean, target: LedgerEntry | null, button: EventTarget | null) {
  // Not before the lender has seen what became of the last one.
  if (unanswered) return void check()
  report.value = null
  opener = button as HTMLElement
  const today = ledger.value!.asOf
  entryForm.value = { kind, marked, target, date: today, openedOn: today, requestKey: crypto.randomUUID() }
}

/** "Review amount": what is typed is checked on the row, before anything is asked. */
function reviewAmount(event: Event) {
  rowError.value = amountError(rowAmount.value) ?? ''
  if (!rowError.value) openEntry('payment', false, null, (event as SubmitEvent).submitter)
}

/** Closes whichever dialog is open. */
async function closeDialog() {
  const entry = entryForm.value
  cancelForm.value = null
  entryForm.value = null
  await nextTick()
  if (opener?.isConnected) return opener.focus()
  // The button has gone: to the row that is next to pay, or to the list that was undone from.
  const nextRow = [...document.querySelectorAll<HTMLElement>('.pay')].find((row) => row.offsetParent)
  const near = entry?.kind === 'payment' ? nextRow : entry ? historyHeading.value : null
  ;(near ?? heading.value)?.focus()
}

/** A long schedule puts the row to pay far down. */
function goToNext() {
  const row = [...document.querySelectorAll<HTMLElement>('.pay')].find((other) => other.offsetParent)
  row?.scrollIntoView({ block: 'center' })
  row?.focus({ preventScroll: true })
}

/** A dialog's cancel button or Escape: nothing typed is thrown away without asking. */
function askClose() {
  if (lostByClosing()) closing.value = true
  else void close()
}

function keepEditing() {
  closing.value = false
  keep()
}

function discardTyped() {
  // Asked on leaving the page: go. Asked on closing the dialog: close it.
  if (asking.value) return discard()
  closing.value = false
  void close()
}

/** Closes a dialog by the person's choice, then finds out about a write it got no answer to. */
async function close() {
  await closeDialog()
  await check()
}

const discardText = computed(() => {
  if (!closing.value) return 'What you typed will be lost.'
  return cancelForm.value ? 'The reason you typed will be lost.' : 'The date you changed will be lost.'
})

async function done(updated: LoanLedgerResponse) {
  latest++
  ledger.value = updated
  rowAmount.value = ''
  showToast('Loan cancelled.')
  await closeDialog()
}

async function recorded(updated: LoanLedgerResponse, message: string) {
  latest++
  unanswered = null
  report.value = null
  ledger.value = updated
  if (entryForm.value?.kind === 'payment' && !entryForm.value.marked) rowAmount.value = ''
  showToast(message)
  await closeDialog()
}

const shareRows = (entry: LedgerEntry): { caption: string; shares: LedgerShare[] }[] =>
  [
    { caption: 'Money paid, by instalment', shares: entry.allocation?.cash ?? [] },
    { caption: 'Discount, by instalment', shares: entry.allocation?.discount ?? [] },
  ].filter((part) => part.shares.length)

/** Says which payment the Undo button is for. */
const undoName = (entry: LedgerEntry) => ` payment of ${pesos(entry.cashCentavos)} dated ${calendarDate(entry.date)}`
</script>

<template>
  <div class="head-row">
    <div class="head-title">
      <p class="crumb"><RouterLink :to="{ name: 'loans' }">Loans</RouterLink></p>
      <h1 ref="heading" class="break" tabindex="-1">{{ title }}</h1>
      <p v-if="loan" class="muted sub">
        Principal {{ pesos(loan.principalCentavos) }}. Released {{ calendarDate(loan.releaseDate) }}.
        <LoanBadges :figures="figures" />
      </p>
    </div>
    <button v-if="ledger?.canCancel" type="button" class="btn danger" @click="askCancel">Cancel loan</button>
  </div>

  <div v-if="notFound" class="panel empty narrow">
    <p>There is no loan of yours at this address. Find it in the list.</p>
    <RouterLink class="btn" :to="{ name: 'loans' }">Back to loans</RouterLink>
  </div>
  <div v-else-if="loadError && !ledger" class="note err narrow">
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
    <div v-if="report" ref="writeNote" class="note" :class="report.style" tabindex="-1">
      <div role="alert">{{ report.text }}</div>
      <button v-if="report.retry" type="button" class="btn" @click="check">Try again</button>
    </div>
    <div v-if="ledger.cancellation" class="note warn">
      <p>
        <strong>Cancelled on {{ calendarDate(ledger.cancellation.date) }}.</strong> Nothing is owed and no payments can be
        made.
      </p>
      <p class="pre-line break">Reason: {{ ledger.cancellation.reason }}</p>
    </div>
    <LedgerStanding :figures="figures" />

    <LedgerSummary v-if="owing" :owing="owing" :as-of="ledger.asOf">
      <dd v-if="payNumber">
        <button type="button" class="link small" @click="goToNext">Go to instalment {{ payNumber }}</button>
      </dd>
    </LedgerSummary>

    <LedgerSchedule
      :instalments="ledger.instalments"
      :principal-centavos="loan.principalCentavos"
      :total-interest-centavos="loan.totalInterestCentavos"
      :owing="owing"
      :as-of="ledger.asOf"
      :cancelled="cancelled"
      :pay-number="payNumber"
    >
      <template #pay="{ number }">
        <PayControls
          v-model="rowAmount"
          :number="number"
          :error="rowError"
          @mark="openEntry('payment', true, null, $event.currentTarget)"
          @review="reviewAmount"
        />
      </template>
    </LedgerSchedule>

    <div class="cols loan-cols">
      <section aria-labelledby="history-title">
        <div class="section-head"><h2 id="history-title" ref="historyHeading" tabindex="-1">Payments</h2></div>
        <div v-if="!ledger.entries.length" class="panel empty">
          <p v-if="payNumber">No payments yet. Use Mark as paid on the schedule when the borrower pays.</p>
          <p v-else>No payments recorded.</p>
        </div>
        <ul v-else class="panel rows" aria-label="Entries on this loan, latest first">
          <LedgerEntryItem
            v-for="entry in newestFirst"
            :key="entry.id"
            :title="entryTitle(entry)"
            :date="entry.date"
            :cash-centavos="entry.type === 'payment' || entry.type === 'payoff' ? entry.cashCentavos : null"
            :undone="entry.reversed"
            :shares="shareRows(entry)"
          >
            <p v-if="entry.type === 'payoff'" class="small num">Discount {{ pesos(entry.discountCentavos) }}</p>
            <p v-if="entry.type === 'reversal'" class="small muted">{{ reversalText(entry, ledger.entries) }}</p>
            <template v-if="canUndo(ledger, entry)" #action>
              <button type="button" class="link small" @click="openEntry('undo', false, entry, $event.currentTarget)">
                Undo<span class="sr">{{ undoName(entry) }}</span>
              </button>
            </template>
          </LedgerEntryItem>
        </ul>
        <p v-if="ledger.entries.some((entry) => canUndo(ledger!, entry))" class="table-notes small muted">
          Payments cannot be edited or deleted. Only the latest one can be undone.
        </p>
      </section>

      <LoanTerms :loan="loan">
        <dt>Borrower</dt>
        <dd class="break">
          <RouterLink :to="{ name: 'borrower-detail', params: { id: loan.borrower.id } }">
            {{ loan.borrower.name }}
          </RouterLink>
        </dd>
      </LoanTerms>
    </div>
  </template>

  <CancelLoanDialog
    v-if="cancelForm && loan"
    v-model:reason="cancelForm.reason"
    v-model:busy="cancelling"
    :loan-id="id"
    :borrower-name="loan.borrower.name"
    :principal-centavos="loan.principalCentavos"
    :request-key="cancelForm.requestKey"
    @close="askClose"
    @cancelled="done"
    @outdated="load(true)"
  />
  <EntryDialog
    v-if="entryForm && ledger"
    :key="entryForm.requestKey"
    v-model:date="entryForm.date"
    v-model:amount="rowAmount"
    v-model:busy="recording"
    :kind="entryForm.kind"
    :marked="entryForm.marked"
    :target="entryForm.target"
    :opened-on="entryForm.openedOn"
    :ledger="ledger"
    :request-key="entryForm.requestKey"
    @close="askClose"
    @saved="recorded"
    @outdated="load(true)"
    @unanswered="noAnswer"
    @answered="unanswered = null"
  />
  <!-- On top of the open dialog, which keeps what was typed. -->
  <DiscardDialog v-if="asking || closing" @keep="keepEditing" @discard="discardTyped">
    {{ discardText }}
  </DiscardDialog>
</template>
