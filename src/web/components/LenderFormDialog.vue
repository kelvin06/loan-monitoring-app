<!-- Adds a lender, or edits one when `lender` is given. -->
<script setup lang="ts">
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { LenderSummary, ResetLenderPasswordResponse } from '../../shared/api'
import { createLender, updateLender, type ApiFailure } from '../api'
import { lenderChanged, lenderErrors, lenderFailure, type Errors, type LenderFields } from '../forms'
import { lostSession } from '../lostSession'
import AppDialog from './AppDialog.vue'
import FormField from './FormField.vue'

const props = defineProps<{ lender?: LenderSummary }>()
/** True while a request is on its way. */
const busy = defineModel<boolean>('busy', { default: false })
/** True while the fields hold something that is not saved, so that closing the dialog can ask first. */
const changed = defineModel<boolean>('changed', { default: false })
const emit = defineEmits<{
  close: []
  /** The list may be out of date: a request got no answer, so it may or may not have been saved. */
  unsure: []
  created: [response: ResetLenderPasswordResponse]
  alreadyCreated: [lender: LenderSummary]
  saved: [lender: LenderSummary]
}>()

const router = useRouter()
const formElement = useTemplateRef<HTMLFormElement>('formElement')

const form = reactive<LenderFields>({ name: props.lender?.name ?? '', email: props.lender?.email ?? '' })
const errors = ref<Errors<keyof LenderFields>>({})
const failure = ref('')
// One per form and resent on every try, so that trying again cannot add a second lender.
const requestKey = props.lender ? '' : crypto.randomUUID()

const emailChanges = computed(() => {
  const typed = form.email.trim().toLowerCase()
  return !!props.lender && !!typed && typed !== props.lender.email.toLowerCase()
})

watch(
  () => lenderChanged(form, props.lender),
  (now) => (changed.value = now),
)

// A field's error goes once its value is changed.
for (const field of ['name', 'email'] as const) {
  watch(
    () => form[field],
    () => delete errors.value[field],
  )
}

async function focusProblem() {
  await nextTick()
  const root = formElement.value
  ;(root?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? root?.querySelector<HTMLElement>('.note'))?.focus()
}

async function refused(result: ApiFailure) {
  if (await lostSession(result, router)) return
  const refusal = lenderFailure(result)
  if (refusal.field) errors.value = { [refusal.field]: refusal.message }
  else failure.value = refusal.message
  // No code from the Worker: whether it was saved is not known.
  if (!result.code) {
    failure.value += props.lender
      ? ' The changes may or may not have been saved. It is safe to save again.'
      : ' The lender may already have been added. Trying again from this form will not add it twice.'
    emit('unsure')
  }
  await focusProblem()
}

async function submit() {
  if (busy.value) return
  failure.value = ''
  errors.value = lenderErrors(form)
  if (Object.keys(errors.value).length) return focusProblem()

  const values = { name: form.name.trim(), email: form.email.trim() }
  busy.value = true
  if (props.lender) {
    const result = await updateLender(props.lender.id, values)
    busy.value = false
    if (!result.ok) return refused(result)
    emit('saved', result.data.lender)
  } else {
    const result = await createLender({ ...values, requestKey })
    busy.value = false
    if (!result.ok) return refused(result)
    if (result.data.alreadyCreated) emit('alreadyCreated', result.data.lender)
    else emit('created', result.data)
  }
}

function close() {
  if (!busy.value) emit('close')
}
</script>

<template>
  <AppDialog :title="lender ? 'Edit lender' : 'Add lender'" :locked="busy" @close="close">
    <form ref="formElement" novalidate @submit.prevent="submit">
      <div v-if="failure" class="note err form-note" role="alert" tabindex="-1">{{ failure }}</div>
      <FormField
        id="lender-name"
        v-model="form.name"
        label="Lender name"
        autocomplete="off"
        :error="errors.name"
        :readonly="busy"
      />
      <FormField
        id="lender-email"
        v-model="form.email"
        type="email"
        label="Email"
        :hint="lender ? 'The lender signs in with this email.' : 'The lender signs in with this email and a temporary password.'"
        autocomplete="off"
        spellcheck="false"
        :error="errors.email"
        :readonly="busy"
      />
      <p class="warning" role="status">
        <template v-if="emailChanges">
          Saving a new email signs the lender out. They sign in again with the new email and the same password.
        </template>
      </p>
      <div class="form-actions end">
        <button type="button" class="btn" :aria-disabled="busy" @click="close">Cancel</button>
        <button type="submit" class="btn primary" :aria-disabled="busy">
          <template v-if="lender">{{ busy ? 'Saving…' : 'Save changes' }}</template>
          <template v-else>{{ busy ? 'Adding…' : 'Add lender' }}</template>
        </button>
      </div>
    </form>
  </AppDialog>
</template>
