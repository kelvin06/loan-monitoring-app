<!--
  The fields of a borrower, to add one or to edit `borrower`. It saves them itself; the page or dialog
  around it says what happens next.
-->
<script setup lang="ts">
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { Borrower, CreateBorrowerResponse } from '../../shared/api'
import { createBorrower, updateBorrower, type ApiFailure } from '../api'
import { borrowerErrors, borrowerFailure, type BorrowerFields, type Errors } from '../forms'
import { lostSession } from '../lostSession'
import FormField from './FormField.vue'

const props = defineProps<{ borrower?: Borrower }>()
/** True while a request is on its way. */
const busy = defineModel<boolean>('busy', { default: false })
/** True while an edit differs from what is stored, so that closing it can ask first. */
const changed = defineModel<boolean>('changed', { default: false })
const emit = defineEmits<{
  cancel: []
  /** A request got no answer, so it may or may not have been saved. */
  unsure: []
  created: [response: Extract<CreateBorrowerResponse, { alreadyCreated: false }>]
  alreadyCreated: [borrower: Borrower]
  saved: [borrower: Borrower]
}>()

const router = useRouter()
const formElement = useTemplateRef<HTMLFormElement>('formElement')

const form = reactive<BorrowerFields>({
  name: props.borrower?.name ?? '',
  email: props.borrower?.email ?? '',
  mobile: props.borrower?.mobile ?? '',
  address: props.borrower?.address ?? '',
})
const errors = ref<Errors<keyof BorrowerFields>>({})
const failure = ref('')
// One per form and resent on every try, so that trying again cannot add a second borrower.
const requestKey = props.borrower ? '' : crypto.randomUUID()

const emailChanges = computed(() => {
  const typed = form.email.trim().toLowerCase()
  return !!props.borrower && !!typed && typed !== props.borrower.email.toLowerCase()
})

watch(
  () => {
    const stored = props.borrower
    return (
      !!stored &&
      (form.name.trim() !== stored.name ||
        form.email.trim() !== stored.email ||
        form.mobile.trim() !== stored.mobile ||
        form.address.trim() !== (stored.address ?? ''))
    )
  },
  (now) => (changed.value = now),
)

async function focusProblem() {
  await nextTick()
  const root = formElement.value
  ;(root?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? root?.querySelector<HTMLElement>('.note'))?.focus()
}

async function refused(result: ApiFailure) {
  if (await lostSession(result, router)) return
  const refusal = borrowerFailure(result)
  if (refusal.field) errors.value = { [refusal.field]: refusal.message }
  else failure.value = refusal.message
  // No code from the Worker: whether it was saved is not known.
  if (!result.code) {
    failure.value += props.borrower
      ? ' The changes may or may not have been saved. It is safe to save again.'
      : ' The borrower may already have been added. Trying again from this form will not add them twice.'
    emit('unsure')
  }
  await focusProblem()
}

async function submit() {
  if (busy.value) return
  failure.value = ''
  errors.value = borrowerErrors(form)
  if (Object.keys(errors.value).length) return focusProblem()

  const values = {
    name: form.name.trim(),
    email: form.email.trim(),
    mobile: form.mobile.trim(),
    address: form.address.trim(),
  }
  busy.value = true
  if (props.borrower) {
    const result = await updateBorrower(props.borrower.id, values)
    busy.value = false
    if (!result.ok) return refused(result)
    emit('saved', result.data.borrower)
  } else {
    const result = await createBorrower({ ...values, requestKey })
    busy.value = false
    if (!result.ok) return refused(result)
    if (result.data.alreadyCreated) emit('alreadyCreated', result.data.borrower)
    else emit('created', result.data)
  }
}

function cancel() {
  if (!busy.value) emit('cancel')
}
</script>

<template>
  <form ref="formElement" novalidate @submit.prevent="submit">
    <div v-if="failure" class="note err form-note" role="alert" tabindex="-1">{{ failure }}</div>
    <FormField
      id="borrower-name"
      v-model="form.name"
      label="Full name"
      autocomplete="off"
      :error="errors.name"
      :readonly="busy"
    />
    <FormField
      id="borrower-email"
      v-model="form.email"
      type="email"
      label="Email"
      :hint="
        borrower
          ? 'They sign in with this email and your lender code.'
          : 'They sign in with this email, your lender code and a temporary password.'
      "
      autocomplete="off"
      spellcheck="false"
      :error="errors.email"
      :readonly="busy"
    />
    <p v-if="borrower" class="warning" role="status">
      <template v-if="emailChanges">
        Saving a new email signs the borrower out. They sign in again with the new email and the same password.
      </template>
    </p>
    <FormField
      id="borrower-mobile"
      v-model="form.mobile"
      type="tel"
      label="Mobile number"
      hint="Digits, spaces, + and -, with at least 7 digits."
      autocomplete="off"
      :error="errors.mobile"
      :readonly="busy"
    />
    <FormField
      id="borrower-address"
      v-model="form.address"
      label="Address"
      note="optional"
      autocomplete="off"
      :error="errors.address"
      :readonly="busy"
    />
    <div class="form-actions" :class="{ end: borrower }">
      <template v-if="borrower">
        <button type="button" class="btn" :aria-disabled="busy" @click="cancel">Cancel</button>
        <button type="submit" class="btn primary" :aria-disabled="busy">{{ busy ? 'Saving…' : 'Save changes' }}</button>
      </template>
      <template v-else>
        <button type="submit" class="btn primary" :aria-disabled="busy">{{ busy ? 'Saving…' : 'Save borrower' }}</button>
        <button type="button" class="btn" :aria-disabled="busy" @click="cancel">Cancel</button>
      </template>
    </div>
  </form>
</template>
