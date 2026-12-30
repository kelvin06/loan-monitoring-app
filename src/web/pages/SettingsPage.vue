<!-- The lender's loan defaults: view and save. Nothing is filled in before the first save. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { LenderSettings } from '../../shared/api'
import { FEES_MAX } from '../../shared/settings'
import { getSettings, saveSettings } from '../api'
import AppDialog from '../components/AppDialog.vue'
import FormField from '../components/FormField.vue'
import { askBeforeLeaving, keepPageWhile } from '../leaveGuard'
import { lostSession } from '../lostSession'
import { showToast } from '../session'
import { checkSettings, feeRow, formFrom, settingsFailure, typed, type SettingsErrors, type SettingsForm } from '../settingsForm'

const router = useRouter()
const heading = useTemplateRef<HTMLElement>('heading')
const formElement = useTemplateRef<HTMLFormElement>('formElement')

/** Null until it has loaded. */
const form = ref<SettingsForm | null>(null)
/** What is stored, as the form would show it: anything else on screen is unsaved. */
const stored = ref('')
const neverSaved = ref(false)
const loading = ref(false)
const loadError = ref('')
const saving = ref(false)
const failure = ref('')
const errors = ref<SettingsErrors>({ fees: {} })

const full = computed(() => (form.value?.fees.length ?? 0) >= FEES_MAX)

keepPageWhile(() => saving.value)
const { asking, keep, discard } = askBeforeLeaving(
  () => !!form.value && typed(form.value) !== stored.value,
  () => saving.value,
)

// Where focus was when the question came up: noted before the dialog is drawn and takes it.
let asker: HTMLElement | null = null
watch(asking, (now) => {
  if (now) asker = document.activeElement as HTMLElement | null
})

async function keepEditing() {
  keep()
  await nextTick()
  if (asker?.isConnected && asker !== document.body) asker.focus()
  else heading.value?.focus()
}

function show(settings: LenderSettings | null) {
  form.value = formFrom(settings, form.value?.fees)
  stored.value = typed(form.value)
  neverSaved.value = !settings
}

async function load() {
  if (loading.value) return
  // The error stays on screen while trying again, so that its button keeps the focus.
  loading.value = true
  const result = await getSettings()
  loading.value = false
  if (result.ok) {
    show(result.data.settings)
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

async function focusOn(selector: string) {
  await nextTick()
  formElement.value?.querySelector<HTMLElement>(selector)?.focus()
}

async function focusProblem() {
  await nextTick()
  const root = formElement.value
  const found = ['[aria-invalid="true"]', '[data-problem]'].map((selector) => root?.querySelector<HTMLElement>(selector))
  found.find(Boolean)?.focus()
}

function clearFeeErrors() {
  errors.value = { ...errors.value, fees: {}, list: undefined }
}

function addFee() {
  if (saving.value || !form.value || full.value) return
  const row = feeRow()
  form.value.fees.push(row)
  clearFeeErrors()
  void focusOn(`#fee-name-${row.key}`)
}

function removeFee(index: number) {
  if (saving.value || !form.value) return
  form.value.fees.splice(index, 1)
  clearFeeErrors()
  void focusOn('#add-fee')
}

async function submit() {
  if (saving.value || !form.value) return
  failure.value = ''
  const checked = checkSettings(form.value)
  errors.value = checked.errors
  if (!checked.request) return focusProblem()

  saving.value = true
  const result = await saveSettings(checked.request)
  saving.value = false
  if (result.ok) {
    show(result.data.settings)
    showToast('Settings saved. They apply to new loans only; saved loans do not change.')
    return
  }
  if (await lostSession(result, router)) return
  const refusal = settingsFailure(result, form.value.fees)
  errors.value = refusal.errors
  failure.value = refusal.message
  // No code from the Worker: whether it was saved is not known.
  if (!result.code) failure.value += ' The settings may or may not have been saved. It is safe to save again.'
  await focusProblem()
}
</script>

<template>
  <div class="head-title">
    <h1 ref="heading" tabindex="-1">Settings</h1>
    <p class="muted sub">Defaults for new loans. You will be able to change them on each loan. Saved loans never change.</p>
  </div>

  <div v-if="loadError && !form" class="note err narrow">
    <div role="alert">
      <h2>Could not load your settings</h2>
      <p>{{ loadError }}</p>
    </div>
    <button type="button" class="btn" :aria-disabled="loading" @click="retry">
      {{ loading ? 'Trying…' : 'Try again' }}
    </button>
  </div>
  <div v-else-if="!form" class="panel skel narrow" aria-busy="true">
    <p class="muted" role="status">Loading your settings…</p>
    <i></i><i></i><i></i><i></i>
  </div>
  <template v-else>
    <div v-if="neverSaved" class="note narrow">
      <p class="strong">You have not saved settings yet.</p>
      <p>Choose a method and enter the rate, penalty and grace days. Fees are optional.</p>
    </div>

    <form ref="formElement" class="panel panel-pad narrow" novalidate @submit.prevent="submit">
      <div v-if="failure" class="note err form-note" role="alert" tabindex="-1" data-problem>{{ failure }}</div>

      <div class="pair">
        <div class="field" :class="{ invalid: errors.method }">
          <label for="settings-method">Interest method</label>
          <div class="control">
            <select
              id="settings-method"
              v-model="form.method"
              name="settings-method"
              aria-required="true"
              :aria-invalid="errors.method ? true : undefined"
              :aria-describedby="errors.method ? 'settings-method-error' : undefined"
              :disabled="saving"
            >
              <option value="" disabled>Choose a method</option>
              <option value="flat">Flat</option>
              <option value="diminishing">Diminishing balance</option>
            </select>
          </div>
          <p v-if="errors.method" id="settings-method-error" class="error">{{ errors.method }}</p>
        </div>
        <FormField
          id="settings-rate"
          v-model="form.rate"
          label="Monthly interest rate"
          unit="%"
          hint="0.00% to 20.00%"
          inputmode="decimal"
          autocomplete="off"
          :error="errors.rate"
          :readonly="saving"
        />
        <FormField
          id="settings-penalty"
          v-model="form.penalty"
          label="Late penalty"
          unit="%"
          hint="0.00% to 25.00%, one time per instalment"
          inputmode="decimal"
          autocomplete="off"
          :error="errors.penalty"
          :readonly="saving"
        />
        <FormField
          id="settings-grace"
          v-model="form.grace"
          label="Grace days"
          unit="days"
          hint="0 to 30"
          inputmode="numeric"
          autocomplete="off"
          :error="errors.grace"
          :readonly="saving"
        />
      </div>

      <fieldset class="formset">
        <legend>Fees</legend>
        <div>
          <p v-if="!form.fees.length" class="muted form-note">No fees.</p>
          <div v-for="(fee, index) in form.fees" :key="fee.key" class="fee-row">
            <div :class="{ invalid: errors.fees[fee.key]?.name }">
              <label class="fee-lab" :for="`fee-name-${fee.key}`">Name</label>
              <div class="control">
                <input
                  :id="`fee-name-${fee.key}`"
                  v-model="fee.name"
                  :aria-label="`Fee ${index + 1} name`"
                  aria-required="true"
                  :aria-invalid="errors.fees[fee.key]?.name ? true : undefined"
                  :aria-describedby="errors.fees[fee.key]?.name ? `fee-name-${fee.key}-error` : undefined"
                  autocomplete="off"
                  :readonly="saving"
                />
              </div>
            </div>
            <div>
              <label class="fee-lab" :for="`fee-kind-${fee.key}`">Type</label>
              <div class="control">
                <select :id="`fee-kind-${fee.key}`" v-model="fee.kind" :aria-label="`Fee ${index + 1} type`" :disabled="saving">
                  <option value="fixed">Fixed (₱)</option>
                  <option value="percent">% of principal</option>
                </select>
              </div>
            </div>
            <div :class="{ invalid: errors.fees[fee.key]?.value }">
              <label class="fee-lab" :for="`fee-value-${fee.key}`">Amount or %</label>
              <div class="control money-in">
                <input
                  :id="`fee-value-${fee.key}`"
                  v-model="fee.value"
                  :aria-label="`Fee ${index + 1} amount or %`"
                  aria-required="true"
                  :aria-invalid="errors.fees[fee.key]?.value ? true : undefined"
                  :aria-describedby="errors.fees[fee.key]?.value ? `fee-value-${fee.key}-error` : undefined"
                  inputmode="decimal"
                  autocomplete="off"
                  :readonly="saving"
                />
              </div>
            </div>
            <button type="button" class="btn small" :aria-disabled="saving" @click="removeFee(index)">
              Remove<span class="sr"> fee {{ index + 1 }}</span>
            </button>
            <div v-if="errors.fees[fee.key]" class="fee-errors">
              <p v-if="errors.fees[fee.key]?.name" :id="`fee-name-${fee.key}-error`" class="error">
                {{ errors.fees[fee.key]?.name }}
              </p>
              <p v-if="errors.fees[fee.key]?.value" :id="`fee-value-${fee.key}-error`" class="error">
                {{ errors.fees[fee.key]?.value }}
              </p>
            </div>
          </div>
          <p v-if="errors.list" class="error form-note" role="alert" tabindex="-1" data-problem>{{ errors.list }}</p>
          <button id="add-fee" type="button" class="btn small" :disabled="full" :aria-disabled="saving" @click="addFee">
            Add fee
          </button>
          <p class="hint">Up to {{ FEES_MAX }} fees.</p>
        </div>
      </fieldset>

      <div class="form-actions">
        <button type="submit" class="btn primary" :aria-disabled="saving">{{ saving ? 'Saving…' : 'Save settings' }}</button>
      </div>
    </form>
  </template>

  <AppDialog v-if="asking" title="Discard changes?" @close="keepEditing">
    <p>Your changes to these settings have not been saved.</p>
    <div class="form-actions end">
      <button type="button" class="btn" data-autofocus @click="keepEditing">Keep editing</button>
      <button type="button" class="btn danger" @click="discard">Discard changes</button>
    </div>
  </AppDialog>
</template>
