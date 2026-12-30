<!--
  Asks for the reason and cancels a loan. The reason and the request key are the page's, which asks
  before a typed reason is thrown away.
-->
<script setup lang="ts">
import { nextTick, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { LoanLedgerResponse } from '../../shared/api'
import { CANCEL_REASON_MAX } from '../../shared/loans'
import { cancelLoan } from '../api'
import { pesos } from '../format'
import { reasonError } from '../loanViews'
import { lostSession } from '../lostSession'
import AppDialog from './AppDialog.vue'

const props = defineProps<{ loanId: number; borrowerName: string; principalCentavos: number; requestKey: string }>()
const reason = defineModel<string>('reason', { required: true })
/** True while the request is on its way. */
const busy = defineModel<boolean>('busy', { default: false })
const emit = defineEmits<{
  close: []
  cancelled: [ledger: LoanLedgerResponse]
  /** The loan may not be as it is shown behind the dialog. */
  outdated: []
}>()

const router = useRouter()
const failureNote = useTemplateRef<HTMLElement>('failureNote')
const input = useTemplateRef<HTMLTextAreaElement>('input')
const error = ref('')
const failure = ref('')
/** The Worker says this loan cannot be cancelled: there is nothing left to try. */
const closedOff = ref(false)
// `busy` is the page's and changes only when it has drawn again, too late to stop a second click.
let sending = false

async function showFailure(message: string) {
  failure.value = message
  await nextTick()
  failureNote.value?.focus()
}

async function confirm() {
  if (sending) return
  failure.value = ''
  error.value = reasonError(reason.value) ?? ''
  if (error.value) return input.value?.focus()

  sending = true
  busy.value = true
  const result = await cancelLoan(props.loanId, { reason: reason.value, requestKey: props.requestKey })
  busy.value = false
  sending = false
  if (result.ok) return emit('cancelled', result.data)
  if (await lostSession(result, router)) return
  if (result.code === 'invalid_reason') {
    error.value = result.message
    await nextTick()
    return input.value?.focus()
  }
  closedOff.value = result.code === 'loan_cancelled' || result.code === 'loan_has_payments'
  // The reason can no longer be used, so closing has nothing to ask about.
  if (closedOff.value) reason.value = ''
  if (closedOff.value || !result.code) emit('outdated')
  const unsure = result.code ? '' : ' The loan may or may not have been cancelled. It is safe to try again.'
  await showFailure(result.message + unsure)
}

function close() {
  if (!busy.value) emit('close')
}
</script>

<template>
  <AppDialog title="Cancel this loan?" :locked="busy" @close="close">
    <p class="break">
      {{ borrowerName }}, principal {{ pesos(principalCentavos) }}. Cancelling is final: nothing is owed, no payments can
      be made and it cannot be reopened. The record is kept.
    </p>
    <div v-if="failure" ref="failureNote" class="note err" role="alert" tabindex="-1">{{ failure }}</div>
    <div v-if="!closedOff" class="field" :class="{ invalid: error }">
      <label for="cancel-reason">Reason</label>
      <div class="control">
        <textarea
          id="cancel-reason"
          ref="input"
          v-model="reason"
          name="cancel-reason"
          rows="3"
          aria-required="true"
          :aria-invalid="error ? true : undefined"
          :aria-describedby="error ? 'cancel-reason-hint cancel-reason-error' : 'cancel-reason-hint'"
          :readonly="busy"
          data-autofocus
        ></textarea>
      </div>
      <p id="cancel-reason-hint" class="hint">
        Up to {{ CANCEL_REASON_MAX }} characters. The borrower sees that the loan was cancelled, not the reason.
      </p>
      <p v-if="error" id="cancel-reason-error" class="error">{{ error }}</p>
    </div>
    <div class="form-actions end">
      <button type="button" class="btn" :aria-disabled="busy" @click="close">{{ closedOff ? 'Close' : 'Keep loan' }}</button>
      <button v-if="!closedOff" type="button" class="btn danger solid" :aria-disabled="busy" @click="confirm">
        {{ busy ? 'Cancelling…' : 'Cancel loan' }}
      </button>
    </div>
  </AppDialog>
</template>
