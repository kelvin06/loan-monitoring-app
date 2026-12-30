<!-- Asks before suspending, reactivating or resetting the password of a lender, then does it. -->
<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { LenderSummary, ResetLenderPasswordResponse } from '../../shared/api'
import { resetLenderPassword, setLenderStatus, type ApiFailure } from '../api'
import { lostSession } from '../lostSession'
import AppDialog from './AppDialog.vue'

export type LenderAction = 'suspend' | 'reactivate' | 'reset'

const props = defineProps<{ action: LenderAction; lender: LenderSummary }>()
/** True while the request is on its way. */
const busy = defineModel<boolean>('busy', { default: false })
const emit = defineEmits<{
  close: []
  /** A request got no answer, so it may or may not have been done. */
  unsure: []
  changed: [lender: LenderSummary]
  reset: [response: ResetLenderPasswordResponse]
}>()

const router = useRouter()
const failureNote = useTemplateRef<HTMLElement>('failureNote')
const failure = ref('')

const text = computed(() => {
  const { name } = props.lender
  return {
    suspend: {
      title: `Suspend ${name}?`,
      body: 'They are signed out now and cannot sign in or change anything until you reactivate them. Their borrowers can still sign in and view their loans, and late penalties keep being added.',
      button: 'Suspend lender',
      busy: 'Suspending…',
      unsure: 'The lender may or may not have been suspended. It is safe to try again.',
    },
    reactivate: {
      title: `Reactivate ${name}?`,
      body: 'They will be able to sign in and make changes again.',
      button: 'Reactivate lender',
      busy: 'Reactivating…',
      unsure: 'The lender may or may not have been reactivated. It is safe to try again.',
    },
    reset: {
      title: `Reset the password of ${name}?`,
      body: 'Their current password stops working and they are signed out. You get a temporary password to give them, shown once and valid for 7 days. The lender can see when this was done.',
      button: 'Reset password',
      busy: 'Resetting…',
      unsure: 'The password may already have been reset. Try again to get one you can hand over.',
    },
  }[props.action]
})

async function refused(result: ApiFailure) {
  if (await lostSession(result, router)) return
  failure.value = result.code ? result.message : `${result.message} ${text.value.unsure}`
  if (!result.code) emit('unsure')
  await nextTick()
  failureNote.value?.focus()
}

async function confirm() {
  if (busy.value) return
  failure.value = ''
  busy.value = true
  if (props.action === 'reset') {
    const result = await resetLenderPassword(props.lender.id)
    busy.value = false
    if (!result.ok) return refused(result)
    emit('reset', result.data)
  } else {
    const result = await setLenderStatus(props.lender.id, props.action)
    busy.value = false
    if (!result.ok) return refused(result)
    emit('changed', result.data.lender)
  }
}

function close() {
  if (!busy.value) emit('close')
}
</script>

<template>
  <AppDialog :title="text.title" :locked="busy" @close="close">
    <p>{{ text.body }}</p>
    <p v-if="action === 'reset' && lender.status === 'suspended'">
      This lender is suspended. A new password does not reactivate them.
    </p>
    <div v-if="failure" ref="failureNote" class="note err" role="alert" tabindex="-1">{{ failure }}</div>
    <div class="form-actions end">
      <button type="button" class="btn" data-autofocus :aria-disabled="busy" @click="close">Cancel</button>
      <button
        type="button"
        class="btn"
        :class="action === 'suspend' ? 'danger solid' : 'primary'"
        :aria-disabled="busy"
        @click="confirm"
      >
        {{ busy ? text.busy : text.button }}
      </button>
    </div>
  </AppDialog>
</template>
