<!-- The lender's loan defaults: view and save. Nothing is filled in before the first save. -->
<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { LenderSettings } from '../../shared/api'
import { getSettings, saveSettings } from '../api'
import DiscardDialog from '../components/DiscardDialog.vue'
import FeeRows from '../components/FeeRows.vue'
import FormField from '../components/FormField.vue'
import { askBeforeLeaving, keepPageWhile } from '../leaveGuard'
import { lostSession } from '../lostSession'
import { showToast } from '../session'
import {
  checkSettings,
  feeErrorsAfter,
  formFrom,
  settingsFailure,
  typed,
  type SettingsErrors,
  type SettingsForm,
} from '../settingsForm'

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

keepPageWhile(() => saving.value)
const { asking, keep, discard } = askBeforeLeaving(
  () => !!form.value && typed(form.value) !== stored.value,
  () => saving.value,
)

function show(settings: LenderSettings | null) {
  form.value = formFrom(settings, form.value?.fees)
  stored.value = typed(form.value)
  neverSaved.value = !settings
}

let left = false
onUnmounted(() => (left = true))

async function load() {
  if (loading.value) return
  // The error stays on screen while trying again, so that its button keeps the focus.
  loading.value = true
  const result = await getSettings()
  // A page that has been left says nothing: after a sign out, its "sign in again" is no news.
  if (left) return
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

async function focusProblem() {
  await nextTick()
  const root = formElement.value
  const found = ['[aria-invalid="true"]', '[data-problem]'].map((selector) => root?.querySelector<HTMLElement>(selector))
  found.find(Boolean)?.focus()
}

// Adding or removing a fee row leaves the errors of the other rows standing. Typing does not replace
// the list, so this does not run for it.
watch(
  () => form.value?.fees,
  (now, before) => {
    if (!now || !before) return
    const fees = feeErrorsAfter(errors.value.fees, before, now)
    // An error about the list as a whole may be settled by a removal, not by an added row.
    const list = now.length < before.length ? undefined : errors.value.list
    errors.value = { ...errors.value, fees, list }
  },
)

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
    <p class="muted sub">Defaults for new loans. You can change them on each loan. Saved loans never change.</p>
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
        <FeeRows v-model:rows="form.fees" :errors="errors" :saving="saving" />
      </fieldset>

      <div class="form-actions">
        <button type="submit" class="btn primary" :aria-disabled="saving">{{ saving ? 'Saving…' : 'Save settings' }}</button>
      </div>
    </form>
  </template>

  <DiscardDialog v-if="asking" @keep="keep" @discard="discard">
    Your changes to these settings have not been saved.
  </DiscardDialog>
</template>
