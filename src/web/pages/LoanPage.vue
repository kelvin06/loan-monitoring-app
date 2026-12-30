<!--
  One loan: what is owed, the schedule, what has been entered and the terms. Payments are recorded on
  the oldest unpaid instalment, the latest one can be undone, and a wrong loan is cancelled here.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { LedgerEntry, LedgerShare, LoanLedgerResponse } from '../../shared/api'
import { getLoan } from '../api'
import CancelLoanDialog from '../components/CancelLoanDialog.vue'
import DiscardDialog from '../components/DiscardDialog.vue'
import EntryDialog from '../components/EntryDialog.vue'
import EntryShares from '../components/EntryShares.vue'
import InstalmentItem from '../components/InstalmentItem.vue'
import LoanBadges from '../components/LoanBadges.vue'
import PayControls from '../components/PayControls.vue'
import ScheduleTable from '../components/ScheduleTable.vue'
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
import { calendarDate, percent, pesos } from '../format'
import { askBeforeLeaving, keepPageWhile } from '../leaveGuard'
import { entryTitle, INSTALMENT_BADGES, rateText, reversalText, scheduleText } from '../loanViews'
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
const report = ref<{ style: string; text: string } | null>(null)
let checking = false
/** A dialog was asked to close with something typed or changed in it. */
const closing = ref(false)
let opener: HTMLElement | null = null
let latest = 0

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
  report.value = outcomeNote(write, outcome)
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
    <div v-if="report" ref="writeNote" class="note" :class="report.style" role="alert" tabindex="-1">
      {{ report.text }}
    </div>
    <div v-if="ledger.cancellation" class="note warn">
      <p>
        <strong>Cancelled on {{ calendarDate(ledger.cancellation.date) }}.</strong> Nothing is owed and no payments can be
        made.
      </p>
      <p class="pre-line break">Reason: {{ ledger.cancellation.reason }}</p>
    </div>
    <div v-if="!figures" class="note warn">
      <p class="strong">Figures unavailable</p>
      <p>
        What is owed on this loan cannot be calculated. It does not mean nothing is owed. The terms and schedule below are
        as saved.
      </p>
    </div>
    <div v-else-if="figures.status === 'fully_paid'" class="note ok">
      <p><strong>Fully paid.</strong> Nothing more is owed on this loan.</p>
    </div>

    <div v-if="owing">
      <dl class="summary">
        <div>
          <dt>Total owed</dt>
          <dd class="big num">{{ pesos(owing.totalOwedCentavos) }}</dd>
        </div>
        <div>
          <dt>Next due</dt>
          <template v-if="owing.nextDue">
            <dd class="mid num">{{ pesos(owing.nextDue.amountCentavos) }}</dd>
            <dd class="small muted">
              {{ calendarDate(owing.nextDue.dueDate) }}{{ owing.nextDue.dueDate === ledger.asOf ? ' (today)' : '' }}
            </dd>
            <dd v-if="payNumber">
              <button type="button" class="link small" @click="goToNext">Go to instalment {{ payNumber }}</button>
            </dd>
          </template>
          <dd v-else class="mid">Nothing due</dd>
        </div>
        <div>
          <dt>Overdue</dt>
          <dd class="mid num" :class="{ 'is-over': owing.overdueCentavos > 0 }">{{ pesos(owing.overdueCentavos) }}</dd>
        </div>
      </dl>
      <p class="table-notes small muted">As of {{ calendarDate(ledger.asOf) }} in Manila.</p>
    </div>

    <section aria-labelledby="schedule-title">
      <div class="section-head"><h2 id="schedule-title">Schedule</h2></div>
      <template v-if="owing">
        <div class="panel ledger-wide">
          <table class="figures">
            <caption class="sr">Schedule with unpaid amounts, as of {{ calendarDate(ledger.asOf) }}</caption>
            <thead>
              <tr>
                <th scope="col">No.</th>
                <th scope="col">Due date</th>
                <th scope="col" class="r">Instalment</th>
                <th scope="col" class="r">Unpaid penalty</th>
                <th scope="col" class="r">Unpaid interest</th>
                <th scope="col" class="r">Unpaid principal</th>
                <th scope="col" class="r">Unpaid total</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="row in ledger.instalments" :key="row.number">
                <tr :class="{ 'is-next': row.number === payNumber }">
                  <th scope="row" class="num">{{ row.number }}</th>
                  <td class="nowrap">{{ calendarDate(row.dueDate) }}</td>
                  <td class="r num muted">{{ pesos(row.totalCentavos) }}</td>
                  <template v-if="row.state">
                    <td class="r num">
                      {{ pesos(row.state.unpaidPenaltyCentavos) }}
                      <span v-if="row.state.penaltyCentavos !== row.state.unpaidPenaltyCentavos" class="small muted block">
                        {{ pesos(row.state.penaltyCentavos) }} charged
                      </span>
                    </td>
                    <td class="r num">{{ pesos(row.state.unpaidInterestCentavos) }}</td>
                    <td class="r num">{{ pesos(row.state.unpaidPrincipalCentavos) }}</td>
                    <td class="r num strong">{{ pesos(row.state.unpaidCentavos) }}</td>
                    <td>
                      <span v-if="row.state.status" class="badge" :class="INSTALMENT_BADGES[row.state.status].style">
                        {{ INSTALMENT_BADGES[row.state.status].text }}
                      </span>
                    </td>
                  </template>
                </tr>
                <tr v-if="row.number === payNumber" class="pay-tr">
                  <td colspan="8">
                    <PayControls
                      v-model="rowAmount"
                      :number="row.number"
                      :error="rowError"
                      @mark="openEntry('payment', true, null, $event.currentTarget)"
                      @review="reviewAmount"
                    />
                  </td>
                </tr>
              </template>
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colspan="3">Total owed</th>
                <td class="r num">{{ pesos(owing.unpaidPenaltyCentavos) }}</td>
                <td class="r num">{{ pesos(owing.unpaidInterestCentavos) }}</td>
                <td class="r num">{{ pesos(owing.unpaidPrincipalCentavos) }}</td>
                <td class="r num">{{ pesos(owing.totalOwedCentavos) }}</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
        <div class="panel ledger-narrow">
          <ul class="rows inst-list" aria-label="Schedule with unpaid amounts">
            <InstalmentItem
              v-for="row in ledger.instalments"
              :key="row.number"
              :number="row.number"
              :due-date="row.dueDate"
              :amount-centavos="row.state?.unpaidCentavos ?? row.totalCentavos"
              amount-label="Unpaid"
              :badge="row.state?.status ? INSTALMENT_BADGES[row.state.status] : undefined"
              :parts="[
                ['Unpaid penalty', row.state?.unpaidPenaltyCentavos ?? 0],
                ['Unpaid interest', row.state?.unpaidInterestCentavos ?? 0],
                ['Unpaid principal', row.state?.unpaidPrincipalCentavos ?? 0],
                ['Scheduled instalment', row.totalCentavos],
                ['Penalty charged', row.state?.penaltyCentavos ?? 0],
              ]"
            >
              <PayControls
                v-if="row.number === payNumber"
                v-model="rowAmount"
                :number="row.number"
                :error="rowError"
                @mark="openEntry('payment', true, null, $event.currentTarget)"
                @review="reviewAmount"
              />
            </InstalmentItem>
          </ul>
          <div class="inst-foot">
            <span>Total owed</span>
            <span class="num">{{ pesos(owing.totalOwedCentavos) }}</span>
          </div>
        </div>
      </template>
      <template v-else>
        <ScheduleTable
          :rows="ledger.instalments"
          :principal-centavos="loan.principalCentavos"
          :interest-centavos="loan.totalInterestCentavos"
          :total-centavos="loan.principalCentavos + loan.totalInterestCentavos"
        />
        <p v-if="cancelled" class="table-notes small muted">The schedule is kept for reference. It is not owed.</p>
      </template>
    </section>

    <div class="cols loan-cols">
      <section aria-labelledby="history-title">
        <div class="section-head"><h2 id="history-title" ref="historyHeading" tabindex="-1">Payments</h2></div>
        <div v-if="!ledger.entries.length" class="panel empty">
          <p v-if="payNumber">No payments yet. Use Mark as paid on the schedule when the borrower pays.</p>
          <p v-else>No payments recorded.</p>
        </div>
        <ul v-else class="panel rows" aria-label="Entries on this loan, latest first">
          <li v-for="entry in newestFirst" :key="entry.id">
            <div class="entry-main">
              <div>
                <strong>{{ entryTitle(entry) }}</strong>
                <span v-if="entry.reversed" class="badge b-reversed">Undone</span>
                <p class="small muted">Dated {{ calendarDate(entry.date) }}</p>
                <p v-if="entry.type === 'payoff'" class="small num">Discount {{ pesos(entry.discountCentavos) }}</p>
                <p v-if="entry.type === 'reversal'" class="small muted">{{ reversalText(entry, ledger.entries) }}</p>
              </div>
              <div v-if="entry.type === 'payment' || entry.type === 'payoff'" class="entry-side">
                <p class="num strong" :class="{ struck: entry.reversed }">{{ pesos(entry.cashCentavos) }}</p>
                <button
                  v-if="canUndo(ledger, entry)"
                  type="button"
                  class="link small"
                  @click="openEntry('undo', false, entry, $event.currentTarget)"
                >
                  Undo<span class="sr">{{ undoName(entry) }}</span>
                </button>
              </div>
            </div>
            <details v-if="shareRows(entry).length" class="alloc">
              <summary>Where it went<span class="sr">: {{ entryTitle(entry) }} dated {{ calendarDate(entry.date) }}</span></summary>
              <EntryShares :parts="shareRows(entry)" />
            </details>
          </li>
        </ul>
        <p v-if="ledger.entries.some((entry) => canUndo(ledger!, entry))" class="table-notes small muted">
          Payments cannot be edited or deleted. Only the latest one can be undone.
        </p>
      </section>

      <section aria-labelledby="terms-title">
        <div class="section-head"><h2 id="terms-title">Loan terms</h2></div>
        <div class="panel panel-pad">
          <dl class="kv flush">
            <dt>Borrower</dt>
            <dd class="break">
              <RouterLink :to="{ name: 'borrower-detail', params: { id: loan.borrower.id } }">
                {{ loan.borrower.name }}
              </RouterLink>
            </dd>
            <dt>Loan amount</dt>
            <dd class="num">{{ pesos(loan.loanAmountCentavos) }}</dd>
            <dt>Down payment</dt>
            <dd class="num">{{ pesos(loan.downPaymentCentavos) }}</dd>
            <dt>Principal</dt>
            <dd class="num">{{ pesos(loan.principalCentavos) }}</dd>
            <dt>Rate per month</dt>
            <dd>{{ rateText(loan.rateBp, loan.method) }}</dd>
            <dt>Schedule</dt>
            <dd>{{ scheduleText(loan.scheduleType, loan.dueDays, loan.termMonths) }}</dd>
            <dt>Release date</dt>
            <dd>{{ calendarDate(loan.releaseDate) }}</dd>
            <dt>First due</dt>
            <dd>{{ calendarDate(loan.firstDueDate) }}</dd>
            <dt>Late penalty</dt>
            <dd class="num">{{ percent(loan.penaltyBp) }}</dd>
            <dt>Grace days</dt>
            <dd class="num">{{ loan.graceDays }}</dd>
            <dt>Total interest</dt>
            <dd class="num">{{ pesos(loan.totalInterestCentavos) }}</dd>
            <template v-for="fee in loan.fees" :key="fee.name">
              <dt class="break">{{ fee.name }}</dt>
              <dd class="num">{{ pesos(fee.amountCentavos) }}</dd>
            </template>
            <template v-if="!loan.fees.length">
              <dt>Fees</dt>
              <dd>None</dd>
            </template>
            <dt>Money released</dt>
            <dd class="num">{{ pesos(loan.moneyReleasedCentavos) }}</dd>
          </dl>
          <p class="small muted terms-note">Terms are fixed once a loan is saved.</p>
        </div>
      </section>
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
