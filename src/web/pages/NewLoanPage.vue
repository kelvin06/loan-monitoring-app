<!--
  A new loan: choose the borrower, fill the terms (prefilled from the settings), check the schedule the
  Worker works out, then save. One page, so that going back to edit keeps what was typed.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { LoanPreviewResponse, LoanTermsRequest } from '../../shared/api'
import { createLoan, getBorrower, getSettings, previewLoan, type ApiFailure } from '../api'
import BorrowerPicker from '../components/BorrowerPicker.vue'
import DiscardDialog from '../components/DiscardDialog.vue'
import FeeRows from '../components/FeeRows.vue'
import FormField from '../components/FormField.vue'
import ScheduleTable from '../components/ScheduleTable.vue'
import { calendarDate, documentTitle, pesos } from '../format'
import { askBeforeLeaving, keepPageWhile } from '../leaveGuard'
import {
  checkLoan,
  copyOfLoan,
  loanFailure,
  loanFormFrom,
  loanTyped,
  PAST_RELEASE,
  releaseWarning,
  withoutStale,
  type LoanErrors,
  type LoanForm,
} from '../loanForm'
import { penaltyText, rateText, scheduleText } from '../loanViews'
import { lostSession } from '../lostSession'
import { showToast } from '../session'

const router = useRouter()
// Set on /borrowers/:id/loans/new: the borrower is the one in the address.
const fixedId = Number(useRoute().params.id) || null
const heading = useTemplateRef<HTMLElement>('heading')
const formElement = useTemplateRef<HTMLFormElement>('formElement')

const borrower = ref<{ id: number; name: string } | null>(null)
const borrowerMissing = ref(false)

/** Null until the settings have loaded. */
const form = ref<LoanForm | null>(null)
/** The form as prefilled: anything else in it was typed. */
let prefilled = ''
const neverSaved = ref(false)
const loading = ref(false)
const loadError = ref('')

const errors = ref<LoanErrors>({ fees: {} })
const failure = ref('')
/** The loan a failed save says this form already made. */
const madeBefore = ref<number | null>(null)
const review = ref<{ preview: LoanPreviewResponse['preview']; terms: LoanTermsRequest } | null>(null)
const previewing = ref(false)
const saving = ref(false)
let saved = false
// One per form and resent on every try, so that trying again cannot add a second loan.
const requestKey = crypto.randomUUID()

const busy = computed(() => previewing.value || saving.value)
const semi = computed(() => form.value?.schedule === 'semi_monthly')
const dirty = () => !saved && !!form.value && loanTyped(form.value) !== prefilled

// An error goes as soon as what it was about is changed.
watch(
  () => form.value && copyOfLoan(form.value),
  (now, before) => {
    if (now && before) errors.value = withoutStale(errors.value, before, now)
  },
)

keepPageWhile(() => saving.value)
const { asking, keep, discard } = askBeforeLeaving(dirty, () => saving.value)

const dateHint = (value: string | undefined, otherwise: string) => (value ? calendarDate(value) : otherwise)

const listTarget = fixedId ? { name: 'borrower-detail', params: { id: fixedId } } : { name: 'loans' }

let left = false
onUnmounted(() => (left = true))

async function load() {
  if (loading.value) return
  // The error stays on screen while trying again, so that its button keeps the focus.
  loading.value = true
  const [settings, person] = await Promise.all([getSettings(), fixedId ? getBorrower(fixedId) : null])
  // A page that has been left says nothing: after a sign out, its "sign in again" is no news.
  if (left) return
  loading.value = false
  if (person && !person.ok && person.code === 'not_found') {
    borrowerMissing.value = true
    document.title = documentTitle('Borrower not found')
    loadError.value = ''
    return
  }
  const failed = !settings.ok ? settings : person && !person.ok ? person : null
  if (failed) {
    if (!(await lostSession(failed, router))) loadError.value = failed.message
    return
  }
  if (!settings.ok) return
  if (person?.ok) borrower.value = { id: person.data.borrower.id, name: person.data.borrower.name }
  form.value = loanFormFrom(settings.data.settings)
  prefilled = loanTyped(form.value)
  neverSaved.value = !settings.data.settings
  loadError.value = ''
}

async function retry() {
  await load()
  if (loadError.value) return
  // The button that had focus is gone.
  await nextTick()
  heading.value?.focus()
}

onMounted(load)

async function focusHeading() {
  await nextTick()
  heading.value?.focus({ preventScroll: true })
  window.scrollTo({ top: 0 })
}

async function focusProblem() {
  await nextTick()
  const root = formElement.value
  const found = ['[aria-invalid="true"]', '[data-problem]'].map((selector) => root?.querySelector<HTMLElement>(selector))
  found.find(Boolean)?.focus()
}

async function pick(chosen: { id: number; name: string }) {
  borrower.value = chosen
  await nextTick()
  document.getElementById('loan-amount')?.focus()
}

async function changeBorrower() {
  if (busy.value) return
  borrower.value = null
  await nextTick()
  document.getElementById('picker-search')?.focus()
}

const hasFieldErrors = ({ fees, ...rest }: LoanErrors) => !!Object.keys(fees).length || Object.values(rest).some(Boolean)

/** A refusal about the terms goes back to the form, on the field it is about. */
async function showRefusal(result: ApiFailure) {
  const refusal = loanFailure(result, form.value!.fees)
  errors.value = refusal.errors
  failure.value = refusal.message
  review.value = null
  await focusProblem()
}

async function reviewLoan() {
  if (busy.value || !form.value || !borrower.value) return
  failure.value = ''
  madeBefore.value = null
  const checked = checkLoan(form.value)
  errors.value = checked.errors
  if (!checked.request) return focusProblem()

  previewing.value = true
  const result = await previewLoan(borrower.value.id, checked.request)
  if (left) return
  previewing.value = false
  if (result.ok) {
    review.value = { preview: result.data.preview, terms: checked.request }
    await focusHeading()
    return
  }
  if (await lostSession(result, router)) return
  if (result.code === 'not_found') {
    failure.value = 'That borrower could not be found. Choose the borrower again.'
    return focusProblem()
  }
  await showRefusal(result)
}

async function backToEdit() {
  if (saving.value) return
  review.value = null
  failure.value = ''
  madeBefore.value = null
  await focusHeading()
}

async function save() {
  if (saving.value || !review.value || !borrower.value) return
  failure.value = ''
  madeBefore.value = null
  saving.value = true
  const result = await createLoan(borrower.value.id, { ...review.value.terms, requestKey })
  saving.value = false
  if (result.ok) {
    saved = true
    showToast(result.data.alreadyCreated ? 'This loan was already saved. Nothing new was added.' : 'Loan saved.')
    await router.replace({ name: 'loan-ledger', params: { id: result.data.loanId } })
    return
  }
  if (await lostSession(result, router)) return
  const refusal = loanFailure(result, form.value!.fees)
  if (hasFieldErrors(refusal.errors)) return showRefusal(result)
  failure.value = refusal.message
  madeBefore.value = result.loanId ?? null
  // No code from the Worker: whether it was saved is not known.
  if (!result.code) {
    failure.value += ' The loan may or may not have been saved. Saving again from here will not add it twice.'
  }
  await nextTick()
  document.getElementById('save-failure')?.focus()
}
</script>

<template>
  <div class="head-title">
    <p class="crumb">
      <RouterLink v-if="borrowerMissing" :to="{ name: 'borrowers' }">Borrowers</RouterLink>
      <RouterLink v-else-if="fixedId" :to="listTarget">{{ borrower?.name ?? 'Borrower' }}</RouterLink>
      <RouterLink v-else :to="listTarget">Loans</RouterLink>
    </p>
    <h1 ref="heading" tabindex="-1">
      {{ borrowerMissing ? 'Borrower not found' : review ? 'Review loan' : 'New loan' }}
    </h1>
    <p v-if="review" class="muted sub">For {{ borrower?.name }}. Not saved yet.</p>
    <p v-else-if="!borrowerMissing" class="muted sub">You check the full schedule before saving.</p>
  </div>

  <div v-if="borrowerMissing" class="panel empty narrow">
    <p>There is no borrower of yours at this address. Find them in the list.</p>
    <RouterLink class="btn" :to="{ name: 'borrowers' }">Back to borrowers</RouterLink>
  </div>
  <div v-else-if="loadError && !form" class="note err narrow">
    <div role="alert">
      <h2>Could not load the loan form</h2>
      <p>{{ loadError }}</p>
    </div>
    <button type="button" class="btn" :aria-disabled="loading" @click="retry">
      {{ loading ? 'Trying…' : 'Try again' }}
    </button>
  </div>
  <div v-else-if="!form" class="panel skel narrow" aria-busy="true">
    <p class="muted" role="status">Loading the loan form…</p>
    <i></i><i></i><i></i><i></i>
  </div>

  <template v-else-if="review">
    <div v-if="review.preview.releaseIsPast" class="note warn">{{ PAST_RELEASE }}</div>

    <dl class="summary">
      <div>
        <dt>Money released to the borrower</dt>
        <dd class="big num">{{ pesos(review.preview.moneyReleasedCentavos) }}</dd>
      </div>
      <div>
        <dt>Total interest</dt>
        <dd class="mid num">{{ pesos(review.preview.totalInterestCentavos) }}</dd>
      </div>
      <div>
        <dt>Total to pay</dt>
        <dd class="mid num">{{ pesos(review.preview.totalToPayCentavos) }}</dd>
      </div>
    </dl>

    <div class="cols loan-cols">
      <section aria-labelledby="amounts-title">
        <div class="section-head"><h2 id="amounts-title">Amounts</h2></div>
        <div class="panel panel-pad">
          <dl class="kv flush">
            <dt>Loan amount</dt>
            <dd class="num">{{ pesos(review.terms.loanAmountCentavos) }}</dd>
            <dt>Down payment (not a ledger payment)</dt>
            <dd class="num">{{ pesos(review.terms.downPaymentCentavos) }}</dd>
            <dt class="strong">Principal</dt>
            <dd class="num strong">{{ pesos(review.preview.principalCentavos) }}</dd>
            <template v-for="fee in review.preview.fees" :key="fee.name">
              <dt class="break">{{ fee.name }}</dt>
              <dd class="num">{{ pesos(fee.amountCentavos) }}</dd>
            </template>
            <dt>Total fees</dt>
            <dd class="num">{{ pesos(review.preview.feeTotalCentavos) }}</dd>
            <dt class="strong">Money released</dt>
            <dd class="num strong">{{ pesos(review.preview.moneyReleasedCentavos) }}</dd>
          </dl>
        </div>
      </section>
      <section aria-labelledby="terms-title">
        <div class="section-head"><h2 id="terms-title">Terms</h2></div>
        <div class="panel panel-pad">
          <dl class="kv flush">
            <dt>Rate per month</dt>
            <dd>{{ rateText(review.terms.rateBp, review.terms.method) }}</dd>
            <dt>Schedule</dt>
            <dd>{{ scheduleText(review.terms.scheduleType, review.preview.dueDays, review.terms.termMonths) }}</dd>
            <dt>Release date</dt>
            <dd>{{ calendarDate(review.terms.releaseDate) }}</dd>
            <dt>First due</dt>
            <dd>{{ calendarDate(review.terms.firstDueDate) }}</dd>
            <dt>Late penalty</dt>
            <dd>{{ penaltyText(review.terms.penaltyBp, review.terms.graceDays) }}</dd>
          </dl>
        </div>
      </section>
    </div>

    <section aria-labelledby="schedule-title">
      <div class="section-head">
        <h2 id="schedule-title">Schedule</h2>
        <p class="small muted">
          {{ review.preview.instalmentCount === 1 ? '1 instalment' : `${review.preview.instalmentCount} instalments` }}
        </p>
      </div>
      <ScheduleTable
        :rows="review.preview.instalments"
        :principal-centavos="review.preview.principalCentavos"
        :interest-centavos="review.preview.totalInterestCentavos"
        :total-centavos="review.preview.totalToPayCentavos"
      />
    </section>

    <div v-if="failure" id="save-failure" class="note err narrow" role="alert" tabindex="-1">
      <p>{{ failure }}</p>
      <p v-if="madeBefore">
        <RouterLink :to="{ name: 'loan-ledger', params: { id: madeBefore } }">Open loan #{{ madeBefore }}</RouterLink>
      </p>
    </div>
    <p class="small muted">A saved loan cannot be changed. A wrong one can only be cancelled, while it has no payments.</p>
    <div class="form-actions flow">
      <button type="button" class="btn primary" :aria-disabled="saving" @click="save">
        {{ saving ? 'Saving…' : 'Save loan' }}
      </button>
      <button type="button" class="btn" :aria-disabled="saving" @click="backToEdit">Back to edit</button>
    </div>
  </template>

  <BorrowerPicker v-else-if="!borrower" @pick="pick" />

  <template v-else>
    <div v-if="neverSaved" class="note narrow">
      <p class="strong">You have not saved settings yet, so nothing is filled in.</p>
      <p>Enter the terms here. <RouterLink :to="{ name: 'settings' }">Save settings</RouterLink> to have them filled in next time.</p>
    </div>

    <form ref="formElement" class="panel panel-pad narrow" novalidate @submit.prevent="reviewLoan">
      <div v-if="failure" class="note err form-note" role="alert" tabindex="-1" data-problem>{{ failure }}</div>

      <div class="chosen">
        <div>
          <p class="small muted">Borrower</p>
          <p class="strong break">{{ borrower.name }}</p>
        </div>
        <button v-if="!fixedId" type="button" class="btn small" :aria-disabled="busy" @click="changeBorrower">
          Change<span class="sr"> borrower</span>
        </button>
      </div>

      <fieldset class="formset">
        <legend>Amount</legend>
        <div class="pair">
          <FormField
            id="loan-amount"
            v-model="form.amount"
            label="Loan amount"
            money
            hint="In pesos"
            inputmode="decimal"
            autocomplete="off"
            :error="errors.amount"
            :readonly="busy"
          />
          <FormField
            id="loan-down"
            v-model="form.down"
            label="Down payment"
            note="optional"
            money
            hint="In pesos. The principal is the loan amount minus this."
            inputmode="decimal"
            autocomplete="off"
            :error="errors.down"
            :readonly="busy"
          />
        </div>
      </fieldset>

      <fieldset class="formset">
        <legend>Interest and schedule</legend>
        <div class="pair">
          <FormField
            id="loan-rate"
            v-model="form.rate"
            label="Monthly interest rate"
            unit="%"
            hint="0.00% to 20.00%"
            inputmode="decimal"
            autocomplete="off"
            :error="errors.rate"
            :readonly="busy"
          />
          <FormField
            id="loan-term"
            v-model="form.term"
            label="Term"
            unit="months"
            hint="1 to 60 months"
            inputmode="numeric"
            autocomplete="off"
            :error="errors.term"
            :readonly="busy"
          />
          <div class="field" :class="{ invalid: errors.method }">
            <label for="loan-method">Interest method</label>
            <div class="control">
              <select
                id="loan-method"
                v-model="form.method"
                name="loan-method"
                aria-required="true"
                :aria-invalid="errors.method ? true : undefined"
                :aria-describedby="errors.method ? 'loan-method-error' : undefined"
                :disabled="busy"
              >
                <option value="" disabled>Choose a method</option>
                <option value="flat">Flat</option>
                <option value="diminishing">Diminishing balance</option>
              </select>
            </div>
            <p v-if="errors.method" id="loan-method-error" class="error">{{ errors.method }}</p>
          </div>
          <div class="field" :class="{ invalid: errors.schedule }">
            <label for="loan-schedule">Payment schedule</label>
            <div class="control">
              <select
                id="loan-schedule"
                v-model="form.schedule"
                name="loan-schedule"
                aria-required="true"
                :aria-invalid="errors.schedule ? true : undefined"
                :aria-describedby="errors.schedule ? 'loan-schedule-error' : undefined"
                :disabled="busy"
              >
                <option value="monthly">Monthly</option>
                <option value="semi_monthly">Semi-monthly</option>
              </select>
            </div>
            <p v-if="errors.schedule" id="loan-schedule-error" class="error">{{ errors.schedule }}</p>
          </div>
        </div>
        <div v-if="semi" class="pair">
          <FormField
            id="loan-day1"
            v-model="form.day1"
            label="First due day of the month"
            hint="1 to 31"
            inputmode="numeric"
            autocomplete="off"
            :error="errors.day1"
            :readonly="busy"
          />
          <FormField
            id="loan-day2"
            v-model="form.day2"
            label="Second due day of the month"
            hint="A day past the month end falls on the last day."
            inputmode="numeric"
            autocomplete="off"
            :error="errors.day2"
            :readonly="busy"
          />
        </div>
      </fieldset>

      <fieldset class="formset">
        <legend>Dates</legend>
        <div class="pair">
          <FormField
            id="loan-release"
            v-model="form.release"
            type="date"
            label="Release date"
            :hint="dateHint(form.release, 'Today or earlier, at most 5 years back')"
            :warning="releaseWarning(form.release)"
            :error="errors.release"
            :readonly="busy"
          />
          <FormField
            id="loan-first"
            v-model="form.first"
            type="date"
            label="First due date"
            :hint="dateHint(form.first, '1 to 60 days after the release date')"
            :error="errors.first"
            :readonly="busy"
          />
        </div>
      </fieldset>

      <fieldset class="formset">
        <legend>Late payments</legend>
        <div class="pair">
          <FormField
            id="loan-penalty"
            v-model="form.penalty"
            label="Late penalty"
            unit="%"
            hint="0.00% to 25.00%, one time per instalment"
            inputmode="decimal"
            autocomplete="off"
            :error="errors.penalty"
            :readonly="busy"
          />
          <FormField
            id="loan-grace"
            v-model="form.grace"
            label="Grace days"
            unit="days"
            hint="0 to 30"
            inputmode="numeric"
            autocomplete="off"
            :error="errors.grace"
            :readonly="busy"
          />
        </div>
      </fieldset>

      <fieldset class="formset">
        <legend>Fees</legend>
        <div>
          <p class="hint form-note">Taken out of the money released. They earn no interest.</p>
          <FeeRows v-model:rows="form.fees" :errors="errors" :saving="busy" />
        </div>
      </fieldset>

      <div class="form-actions">
        <button type="submit" class="btn primary" :aria-disabled="busy">
          {{ previewing ? 'Working out…' : 'Review schedule' }}
        </button>
        <RouterLink class="btn" :to="listTarget">Cancel</RouterLink>
      </div>
    </form>
  </template>

  <DiscardDialog v-if="asking" @keep="keep" @discard="discard">This loan has not been saved.</DiscardDialog>
</template>
