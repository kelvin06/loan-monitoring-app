<!-- One borrower: their loans, a new loan for them, their contact details, edit and password reset. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { Borrower, BorrowerDetailResponse, ResetBorrowerPasswordResponse } from '../../shared/api'
import { getBorrower } from '../api'
import { owed } from '../borrowerList'
import BorrowerEditDialog from '../components/BorrowerEditDialog.vue'
import BorrowerResetDialog from '../components/BorrowerResetDialog.vue'
import DiscardDialog from '../components/DiscardDialog.vue'
import LoanBadges from '../components/LoanBadges.vue'
import TemporaryPasswordDialog from '../components/TemporaryPasswordDialog.vue'
import { calendarDate, documentTitle, pesos } from '../format'
import { askBeforeLeaving, keepPageWhile } from '../leaveGuard'
import { lostSession } from '../lostSession'
import { session, showToast } from '../session'

type Dialog = { kind: 'edit' } | { kind: 'reset' } | { kind: 'password'; issued: ResetBorrowerPasswordResponse }

const router = useRouter()
// The router view is keyed by the path, so this page only ever shows the one borrower.
const id = Number(useRoute().params.id)
const heading = useTemplateRef<HTMLElement>('heading')
const lenderCode = session.user && !session.user.mustChangePassword && session.user.role === 'lender' ? session.user.lenderCode : ''

const detail = ref<BorrowerDetailResponse | null>(null)
const loading = ref(false)
const loadError = ref('')
const notFound = ref(false)
const dialog = ref<Dialog | null>(null)
/** An edit or a reset is on its way. */
const saving = ref(false)
/** The edit dialog holds changes that are not saved. */
const edited = ref(false)
/** The edit dialog was asked to close with such changes. */
const closing = ref(false)
let opener: HTMLElement | null = null
let latest = 0
// A page that has been left says nothing: after a sign out, its "sign in again" is no news.
onUnmounted(() => latest++)

const title = computed(() => detail.value?.borrower.name ?? (notFound.value ? 'Borrower not found' : 'Borrower'))
const anyUnavailable = computed(() => !!detail.value?.loans.some((loan) => !loan.figures))

/** `quiet` refreshes what is on screen, and leaves it there if that fails. */
async function load(quiet = false) {
  const call = ++latest
  // The error stays on screen while trying again, so that its button keeps the focus.
  if (!quiet) loading.value = true
  const result = await getBorrower(id)
  // A later call has taken over.
  if (call !== latest) return
  loading.value = false
  if (result.ok) {
    detail.value = result.data
    loadError.value = ''
    return
  }
  // A refresh behind an open dialog must not move the person away: it may be showing a password.
  if (quiet && dialog.value) return
  if (result.code === 'not_found') {
    notFound.value = true
    document.title = documentTitle('Borrower not found')
    detail.value = null
    // A retry that ends here has ended: there is no error left to show.
    loadError.value = ''
  } else if (!(await lostSession(result, router)) && !detail.value) loadError.value = result.message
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

function open(next: Dialog, event: Event) {
  opener = event.currentTarget as HTMLElement
  edited.value = false
  dialog.value = next
}

async function close() {
  dialog.value = null
  edited.value = false
  closing.value = false
  await nextTick()
  if (opener?.isConnected) opener.focus()
  else heading.value?.focus()
}

/** Puts what the Worker answered on screen at once, then asks for the whole borrower again. */
function store(borrower: Borrower) {
  if (detail.value) detail.value = { ...detail.value, borrower }
  void load(true)
}

async function saved(borrower: Borrower) {
  store(borrower)
  showToast(`Changes to ${borrower.name} were saved.`)
  await close()
}

function issued(response: ResetBorrowerPasswordResponse) {
  dialog.value = { kind: 'password', issued: response }
  store(response.borrower)
}

keepPageWhile(() => saving.value || dialog.value?.kind === 'password')
// After the hold above: a save on its way is waited for, not asked about.
const { asking, keep, discard } = askBeforeLeaving(
  () => dialog.value?.kind === 'edit' && edited.value,
  () => saving.value,
)

/** Cancel or Escape on the edit dialog: typed changes are not thrown away without asking. */
function askClose() {
  if (edited.value) closing.value = true
  else void close()
}

function keepEditing() {
  closing.value = false
  keep()
}

function discardEdit() {
  // Asked on leaving the page: go. Asked on closing the dialog: close it.
  if (asking.value) return discard()
  void close()
}
</script>

<template>
  <div class="head-row">
    <div class="head-title">
      <p class="crumb"><RouterLink :to="{ name: 'borrowers' }">Borrowers</RouterLink></p>
      <h1 ref="heading" class="break" tabindex="-1">{{ title }}</h1>
    </div>
    <div v-if="detail" class="row-actions">
      <button type="button" class="btn" @click="open({ kind: 'edit' }, $event)">Edit</button>
      <button type="button" class="btn" @click="open({ kind: 'reset' }, $event)">Reset password</button>
      <RouterLink class="btn primary" :to="{ name: 'borrower-loan-new', params: { id } }">New loan</RouterLink>
    </div>
  </div>

  <div v-if="notFound" class="panel empty narrow">
    <p>There is no borrower of yours at this address. Find them in the list.</p>
    <RouterLink class="btn" :to="{ name: 'borrowers' }">Back to borrowers</RouterLink>
  </div>
  <div v-else-if="loadError && !detail" class="note err narrow">
    <div role="alert">
      <h2>Could not load this borrower</h2>
      <p>{{ loadError }}</p>
    </div>
    <button type="button" class="btn" :aria-disabled="loading" @click="retry">
      {{ loading ? 'Trying…' : 'Try again' }}
    </button>
  </div>
  <div v-else-if="!detail" class="panel skel" aria-busy="true">
    <p class="muted" role="status">Loading this borrower…</p>
    <i></i><i></i><i></i><i></i>
  </div>
  <div v-else class="cols">
    <section aria-labelledby="loans-title">
      <div class="section-head">
        <h2 id="loans-title">Loans</h2>
        <p v-if="detail.loans.length">
          Total owed
          <strong class="owed num" :class="{ unavailable: detail.totalOwedCentavos === null }">{{
            owed(detail.totalOwedCentavos)
          }}</strong>
        </p>
      </div>

      <div v-if="!detail.loans.length" class="panel empty">
        <h2>No loans yet</h2>
        <p>Create a loan for {{ detail.borrower.name }}. You see the full schedule before you save it.</p>
        <RouterLink class="btn" :to="{ name: 'borrower-loan-new', params: { id } }">Create a loan</RouterLink>
      </div>
      <template v-else>
        <div class="panel loans-wide">
          <table>
            <caption class="sr">Loans of {{ detail.borrower.name }}, latest release first</caption>
            <thead>
              <tr>
                <th scope="col">Released</th>
                <th scope="col" class="r">Principal</th>
                <th scope="col" class="r">Total owed</th>
                <th scope="col" class="r">Overdue</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="loan in detail.loans" :key="loan.id">
                <th scope="row" class="nowrap">
                  <RouterLink class="name-link" :to="{ name: 'loan-ledger', params: { id: loan.id } }">
                    <span class="sr">Loan released </span>{{ calendarDate(loan.releaseDate) }}
                  </RouterLink>
                </th>
                <td class="r num nowrap">{{ pesos(loan.principalCentavos) }}</td>
                <template v-if="loan.figures">
                  <td class="r num nowrap">{{ pesos(loan.figures.totalOwedCentavos) }}</td>
                  <td class="r num nowrap">{{ pesos(loan.figures.overdueCentavos) }}</td>
                  <td><LoanBadges :figures="loan.figures" /></td>
                </template>
                <td v-else colspan="3"><span class="unavailable">Total owed, overdue and status unavailable</span></td>
              </tr>
            </tbody>
          </table>
        </div>
        <ul class="panel rows loans-narrow" :aria-label="`Loans of ${detail.borrower.name}, latest release first`">
          <li v-for="loan in detail.loans" :key="loan.id">
            <div class="row-top">
              <h3>
                <RouterLink class="name-link" :to="{ name: 'loan-ledger', params: { id: loan.id } }">
                  Released {{ calendarDate(loan.releaseDate) }}
                </RouterLink>
              </h3>
              <LoanBadges :figures="loan.figures" />
            </div>
            <dl class="kv">
              <dt>Principal</dt>
              <dd class="num">{{ pesos(loan.principalCentavos) }}</dd>
              <template v-if="loan.figures">
                <dt>Total owed</dt>
                <dd class="num">{{ pesos(loan.figures.totalOwedCentavos) }}</dd>
                <dt>Overdue</dt>
                <dd class="num">{{ pesos(loan.figures.overdueCentavos) }}</dd>
              </template>
              <template v-else>
                <dt>Total owed, overdue and status</dt>
                <dd><span class="unavailable">Unavailable</span></dd>
              </template>
            </dl>
          </li>
        </ul>
        <div class="table-notes small muted">
          <p>As of {{ calendarDate(detail.asOf) }} in Manila. Total owed includes interest not yet due and penalties.</p>
          <p v-if="anyUnavailable">Unavailable means a loan could not be calculated. It does not mean zero.</p>
        </div>
      </template>
    </section>

    <section aria-labelledby="contact-title">
      <div class="section-head">
        <h2 id="contact-title">Contact</h2>
      </div>
      <dl class="panel panel-pad contact">
        <dt>Mobile</dt>
        <dd class="num">{{ detail.borrower.mobile }}</dd>
        <dt>Email</dt>
        <dd>{{ detail.borrower.email }}</dd>
        <dt>Address</dt>
        <dd>{{ detail.borrower.address ?? 'Not given' }}</dd>
      </dl>
    </section>
  </div>

  <BorrowerEditDialog
    v-if="dialog?.kind === 'edit' && detail"
    v-model:busy="saving"
    v-model:changed="edited"
    :borrower="detail.borrower"
    @close="askClose"
    @unsure="load(true)"
    @saved="saved"
  />
  <BorrowerResetDialog
    v-else-if="dialog?.kind === 'reset' && detail"
    v-model:busy="saving"
    :borrower="detail.borrower"
    @close="close"
    @reset="issued"
  />
  <TemporaryPasswordDialog
    v-else-if="dialog?.kind === 'password'"
    title="New temporary password"
    :name="dialog.issued.borrower.name"
    :email="dialog.issued.borrower.email"
    :code="lenderCode"
    :issued="dialog.issued"
    @done="close"
  >
    They sign in with the lender code, their email and this password, then choose their own.
  </TemporaryPasswordDialog>
  <!-- On top of the edit dialog, which keeps what was typed. -->
  <DiscardDialog v-if="asking || closing" @keep="keepEditing" @discard="discardEdit">
    Your changes to this borrower have not been saved.
  </DiscardDialog>
</template>
