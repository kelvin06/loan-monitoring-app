<!--
  Records a payment, or undoes the latest one: the Worker's figures first, then a confirmation. Figures
  of a loan that is not as the page showed it are not offered for confirmation. The date and the amount
  are the page's, which asks before a changed date is thrown away, keeps the amount on the schedule row
  and finds out what became of a write that got no answer.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { EntryPreviewResponse, LedgerEntry, LoanLedgerResponse, PaymentPreviewResponse } from '../../shared/api'
import { previewPayment, previewUndo, recordPayment, undoPayment, type ApiFailure } from '../api'
import {
  checkEntry,
  entryFailure,
  latestPayment,
  pageIsStale,
  paymentNote,
  rowOutcome,
  STALE,
  STATUS_WORDS,
  undoNote,
  UNSURE,
  type EntryErrors,
  type EntryKind,
  type Unanswered,
} from '../entryForm'
import { calendarDate, pesos } from '../format'
import { lostSession } from '../lostSession'
import AppDialog from './AppDialog.vue'
import EntryShares from './EntryShares.vue'
import FormField from './FormField.vue'

const props = defineProps<{
  kind: EntryKind
  /** "Mark as paid": the Worker says what the row owes, so there is no amount to type. */
  marked: boolean
  /** The payment being undone; null for a payment. */
  target: LedgerEntry | null
  /** As on screen behind the dialog. */
  ledger: LoanLedgerResponse
  /** The date as the dialog opened: today in Manila. */
  openedOn: string
  requestKey: string
}>()
const date = defineModel<string>('date', { required: true })
const amount = defineModel<string>('amount', { required: true })
/** True while the write is on its way. */
const busy = defineModel<boolean>('busy', { default: false })
const emit = defineEmits<{
  close: []
  saved: [ledger: LoanLedgerResponse, message: string]
  /** The loan may not be as it is shown behind the dialog. */
  outdated: []
  /** A write got no usable answer: it may have happened. */
  unanswered: [write: Unanswered]
  /** The Worker has since said that it did not. */
  answered: []
}>()

const router = useRouter()
const failureNote = useTemplateRef<HTMLElement>('failureNote')
const figuresBlock = useTemplateRef<HTMLElement>('figuresBlock')

const typed = props.kind === 'payment' && !props.marked
/** What the inputs say, to tell whether the figures on screen are still theirs. */
const asked = () => (props.kind === 'undo' ? '' : `${date.value}|${typed ? amount.value.trim() : ''}`)

/** The Worker's answer and what was asked for it; null until there is one. */
const shown = ref<{ preview: EntryPreviewResponse | PaymentPreviewResponse; asked: string } | null>(null)
const preview = computed(() => (shown.value?.asked === asked() ? shown.value.preview : null))
/** A payment's figures also name the instalment; an undo's do not. */
const payment = computed(() => (props.kind === 'payment' ? (preview.value as PaymentPreviewResponse | null) : null))
const note = computed(() => {
  if (!preview.value) return ''
  return props.kind === 'payment' ? paymentNote(preview.value) : undoNote(preview.value)
})
const errors = ref<EntryErrors>({})
const failure = ref('')
/** The loan changed under the figures: what the Worker said about it. */
const notice = ref('')
const checking = ref(false)
/** Nothing is left to try in this dialog. */
const closedOff = ref(false)
// `busy` is the page's and changes only when it has drawn again, too late to stop a second click.
let sending = false
/** The loan as it was on the page when the button was pressed; null once told that it changed. */
let seen: LoanLedgerResponse | null = props.ledger
let shownAt = 0
let alive = true
onBeforeUnmount(() => (alive = false))

const loanId = props.ledger.loan.id
const borrower = computed(() => props.ledger.loan.borrower.name)
/** A payment is not dated before the latest one. */
const latest = computed(() => latestPayment(props.ledger.entries))
const dateHint = computed(() =>
  latest.value
    ? `Today or earlier, and not before the latest payment, ${calendarDate(latest.value.date)}.`
    : 'Today or earlier.',
)

const title = props.kind === 'undo' ? 'Undo payment?' : props.marked ? 'Mark as paid' : 'Record payment'
const confirmWord = props.kind === 'undo' ? 'Undo payment' : 'Record payment'
const sendingWord = props.kind === 'undo' ? 'Undoing…' : 'Recording…'
const tableCaption = props.kind === 'undo' ? 'Money taken back, by instalment' : 'Money paid, by instalment'

// An error goes once its value is changed, and with it what was said about the last try.
watch(date, () => clearFor('date'))
watch(amount, () => clearFor('amount'))
function clearFor(field: 'date' | 'amount') {
  if (closedOff.value) return
  delete errors.value[field]
  failure.value = ''
}

async function focusError() {
  await nextTick()
  const field = errors.value.amount ? 'amount' : 'date'
  document.getElementById(`entry-${field}`)?.focus()
}

async function showFailure(message: string) {
  failure.value = message
  await nextTick()
  failureNote.value?.focus()
}

function closeOff() {
  closedOff.value = true
  // It can no longer be used, so closing has nothing to ask about.
  date.value = props.openedOn
}

/** A refusal: the figures go, and the reason why is shown. */
async function refused(result: ApiFailure) {
  if (await lostSession(result, router)) return
  emit('outdated')
  const { field, message, closedOff: over } = entryFailure(result, typed)
  shown.value = null
  notice.value = ''
  if (over) closeOff()
  if (!field) return showFailure(message)
  errors.value = { [field]: message }
  await focusError()
}

/** Asks the Worker for the figures of what the inputs say. Writes nothing. */
async function load() {
  if (checking.value) return
  failure.value = ''
  const checked = props.kind === 'payment' ? checkEntry(date.value, typed ? amount.value : null) : null
  errors.value = checked?.errors ?? {}
  if (checked && !checked.request) return focusError()

  const wanted = asked()
  checking.value = true
  const result = checked ? await previewPayment(loanId, checked.request!) : await previewUndo(loanId, props.target!.id)
  checking.value = false
  // Closed while waiting: a preview wrote nothing.
  if (!alive) return
  if (!result.ok) return refused(result)
  if (seen && pageIsStale(result.data, seen)) {
    emit('outdated')
    closeOff()
    return showFailure(STALE)
  }
  shown.value = { preview: result.data, asked: wanted }
  shownAt = performance.now()
  // To the figures, not to the confirm button: a second press of Enter must not confirm unread.
  await nextTick()
  figuresBlock.value?.focus()
}
onMounted(load)

/** Enter in a field: new figures, never a confirmation. */
function submit() {
  if (!preview.value) return load()
  figuresBlock.value?.focus()
}

function write(figures: EntryPreviewResponse) {
  const confirmation = { seq: figures.seq, requestKey: props.requestKey }
  if (props.kind === 'undo') return undoPayment(loanId, props.target!.id, confirmation)
  return recordPayment(loanId, { date: figures.date, amountCentavos: figures.cashCentavos, ...confirmation })
}

async function confirm() {
  const figures = preview.value
  // The second click of a double click on the row lands here before anything could be read.
  if (sending || checking.value || !figures || performance.now() - shownAt < 400) return
  failure.value = ''
  notice.value = ''
  const before = props.ledger.entries.map((entry) => entry.id)
  sending = true
  busy.value = true
  const result = await write(figures)
  busy.value = false
  sending = false
  if (result.ok) return emit('saved', result.data, props.kind === 'undo' ? 'Payment undone.' : 'Payment recorded.')
  // No usable answer: the figures stay, and trying again sends the same request key.
  if (!result.code || result.code === 'internal_error' || result.code === 'db_unavailable') {
    emit('unanswered', {
      kind: props.kind,
      date: props.target?.date ?? figures.date,
      cashCentavos: figures.cashCentavos,
      entryId: props.target?.id ?? null,
      before,
      typed,
    })
    emit('outdated')
    return showFailure(result.message + UNSURE)
  }
  // The request key is looked up first, so any other refusal means that nothing was saved with it.
  emit('answered')
  if (result.code === 'loan_changed') {
    notice.value = result.message
    seen = null
    shown.value = null
    emit('outdated')
    return load()
  }
  await refused(result)
}

function close() {
  if (!busy.value) emit('close')
}
</script>

<template>
  <AppDialog :title="title" :locked="busy" @close="close">
    <div v-if="notice" class="note warn" role="alert">{{ notice }}</div>
    <div v-if="failure" ref="failureNote" class="note err" role="alert" tabindex="-1">{{ failure }}</div>

    <div v-if="closedOff" class="form-actions end">
      <button type="button" class="btn" @click="close">Close</button>
    </div>

    <form v-else novalidate @submit.prevent="submit">
      <p v-if="target" class="break entry-lead">
        Payment of {{ pesos(target.cashCentavos) }} dated {{ calendarDate(target.date) }}, {{ borrower }}.
      </p>
      <p v-else-if="payment" class="break entry-lead">
        {{ borrower }}, instalment {{ payment.row.number }}, due {{ calendarDate(payment.row.dueDate) }}.
      </p>
      <p v-else class="break entry-lead">{{ borrower }}.</p>

      <template v-if="kind === 'payment'">
        <FormField
          v-if="typed"
          id="entry-amount"
          v-model="amount"
          label="Amount received in pesos"
          money
          inputmode="decimal"
          autocomplete="off"
          :error="errors.amount"
          :readonly="checking || busy"
        />
        <FormField
          id="entry-date"
          v-model="date"
          type="date"
          label="Date paid"
          :hint="dateHint"
          :error="errors.date"
          :min="latest?.date ?? ledger.loan.releaseDate"
          :max="ledger.asOf"
          :readonly="checking || busy"
        />
      </template>

      <p v-if="checking" class="muted" role="status">Working out the figures…</p>

      <div
        v-if="preview"
        ref="figuresBlock"
        class="entry-figures"
        role="group"
        aria-label="Check before confirming"
        tabindex="-1"
      >
        <dl class="kv flush">
          <dt class="strong">{{ kind === 'undo' ? 'Amount undone' : 'Amount received' }}</dt>
          <dd class="num entry-amount">{{ pesos(preview.cashCentavos) }}</dd>
          <dt>{{ kind === 'undo' ? 'Undone on' : 'Paid on' }}</dt>
          <dd>{{ calendarDate(preview.date) }}{{ kind === 'undo' ? ' (today)' : '' }}</dd>
          <template v-if="payment">
            <dt>Instalment {{ payment.row.number }} owes on that date</dt>
            <dd class="num">{{ pesos(payment.row.unpaidCentavos) }}</dd>
            <template v-if="payment.row.unpaidPenaltyCentavos">
              <dt>Penalty included</dt>
              <dd class="num">{{ pesos(payment.row.unpaidPenaltyCentavos) }}</dd>
            </template>
          </template>
        </dl>
        <dl class="kv flush entry-effect">
          <dt>Total owed now</dt>
          <dd class="num">{{ pesos(preview.before.totalOwedCentavos) }}</dd>
          <dt class="strong">Total owed after</dt>
          <dd class="num strong">{{ pesos(preview.after.totalOwedCentavos) }}</dd>
          <dt>Loan status after</dt>
          <dd>{{ STATUS_WORDS[preview.after.status] }}</dd>
        </dl>
        <p v-if="payment" class="strong">{{ rowOutcome(payment) }}</p>
        <p v-if="note" class="small muted">{{ note }}</p>
        <!-- Many rows are folded away, so that the buttons are not far down. -->
        <details v-if="preview.allocation.length" class="alloc" :open="preview.allocation.length <= 6">
          <summary>{{ kind === 'undo' ? 'Instalments it comes off' : 'Instalments it pays' }}</summary>
          <EntryShares :parts="[{ caption: tableCaption, shares: preview.allocation }]" />
        </details>
      </div>

      <p v-if="preview" class="small muted entry-terms">
        <template v-if="kind === 'payment'">Payments cannot be edited or deleted. The latest one can be undone.</template>
        <template v-else>
          The payment stays in the history, marked Undone. To put the money back, record a new payment.
        </template>
      </p>

      <div class="form-actions end">
        <button type="button" class="btn" :aria-disabled="busy" @click="close">
          {{ kind === 'undo' ? 'Keep it' : 'Cancel' }}
        </button>
        <button
          v-if="preview"
          type="button"
          class="btn"
          :class="kind === 'undo' ? 'danger solid' : 'primary'"
          :aria-disabled="busy"
          @click="confirm"
        >
          {{ busy ? sendingWord : confirmWord }}
        </button>
        <button v-else type="submit" class="btn primary" :aria-disabled="checking">
          {{ checking ? 'Checking…' : 'Show figures' }}
        </button>
      </div>
    </form>
  </AppDialog>
</template>
