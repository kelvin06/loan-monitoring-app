<!-- Asks before issuing a borrower a new temporary password, then does it. -->
<script setup lang="ts">
import { nextTick, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { Borrower, ResetBorrowerPasswordResponse } from '../../shared/api'
import { resetBorrowerPassword } from '../api'
import { lostSession } from '../lostSession'
import AppDialog from './AppDialog.vue'

const props = defineProps<{ borrower: Borrower }>()
/** True while the request is on its way. */
const busy = defineModel<boolean>('busy', { default: false })
const emit = defineEmits<{ close: []; reset: [response: ResetBorrowerPasswordResponse] }>()

const router = useRouter()
const failureNote = useTemplateRef<HTMLElement>('failureNote')
const failure = ref('')

async function confirm() {
  if (busy.value) return
  failure.value = ''
  busy.value = true
  const result = await resetBorrowerPassword(props.borrower.id)
  busy.value = false
  if (result.ok) return emit('reset', result.data)
  if (await lostSession(result, router)) return
  failure.value = result.code
    ? result.message
    : `${result.message} The password may already have been reset. Try again to get one you can hand over.`
  await nextTick()
  failureNote.value?.focus()
}

function close() {
  if (!busy.value) emit('close')
}
</script>

<template>
  <AppDialog :title="`Reset the password of ${borrower.name}?`" :locked="busy" @close="close">
    <p>
      Their current password stops working and they are signed out. A lock from too many wrong tries on their account is
      lifted. You get a temporary password to give them, shown once and valid for 7 days.
    </p>
    <div v-if="failure" ref="failureNote" class="note err" role="alert" tabindex="-1">{{ failure }}</div>
    <div class="form-actions end">
      <button type="button" class="btn" data-autofocus :aria-disabled="busy" @click="close">Cancel</button>
      <button type="button" class="btn primary" :aria-disabled="busy" @click="confirm">
        {{ busy ? 'Resetting…' : 'Reset password' }}
      </button>
    </div>
  </AppDialog>
</template>
