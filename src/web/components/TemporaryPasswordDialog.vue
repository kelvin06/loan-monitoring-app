<!--
  Shows a lender code and temporary password, the only time the password can be seen. Only Done closes
  it. The password is held in memory only and is gone when this is closed.
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import type { ResetLenderPasswordResponse } from '../../shared/api'
import { manilaDateTime } from '../format'
import AppDialog from './AppDialog.vue'

defineProps<{ title: string; issued: ResetLenderPasswordResponse }>()
const emit = defineEmits<{ done: [] }>()

type Copyable = 'password' | 'code'
const codeValue = useTemplateRef<HTMLElement>('codeValue')
const passwordValue = useTemplateRef<HTMLElement>('passwordValue')
const copied = ref<Copyable | null>(null)
const copyError = ref('')

async function copy(what: Copyable, value: string) {
  copyError.value = ''
  copied.value = null
  try {
    await navigator.clipboard.writeText(value)
    copied.value = what
  } catch {
    // Left selected, so that the keyboard or the context menu can copy it.
    const element = what === 'code' ? codeValue.value : passwordValue.value
    if (element) getSelection()?.selectAllChildren(element)
    copyError.value = 'Could not copy. The text is selected: copy it yourself.'
  }
}

// Reloading or closing the tab would lose the password, so the browser asks first.
const warn = (event: BeforeUnloadEvent) => event.preventDefault()
onMounted(() => addEventListener('beforeunload', warn))
onBeforeUnmount(() => removeEventListener('beforeunload', warn))
</script>

<template>
  <AppDialog :title="title" locked>
    <p>
      Give <strong class="break">{{ issued.lender.name }}</strong> these details. The password is shown only once: copy it
      before you choose Done.
    </p>
    <dl class="secrets">
      <dt>Email</dt>
      <dd class="break">{{ issued.lender.email }}</dd>
      <dt>Temporary password</dt>
      <dd class="copy-row">
        <code ref="passwordValue" class="secret">{{ issued.temporaryPassword }}</code>
        <button type="button" class="btn small" data-autofocus @click="copy('password', issued.temporaryPassword)">
          {{ copied === 'password' ? 'Copied' : 'Copy' }}<span class="sr"> temporary password</span>
        </button>
      </dd>
      <dt>Lender code</dt>
      <dd class="copy-row">
        <code ref="codeValue" class="secret">{{ issued.lender.code }}</code>
        <button type="button" class="btn small" @click="copy('code', issued.lender.code)">
          {{ copied === 'code' ? 'Copied' : 'Copy' }}<span class="sr"> lender code</span>
        </button>
      </dd>
    </dl>
    <p class="sr" role="status">
      {{ copied === 'password' ? 'Temporary password copied.' : copied === 'code' ? 'Lender code copied.' : '' }}
    </p>
    <p v-if="copyError" class="error" role="alert">{{ copyError }}</p>
    <p class="muted small">
      The password works until {{ manilaDateTime(issued.temporaryPasswordExpiresAt) }} (Manila time). The lender leaves
      the code empty when signing in; their borrowers type it.
    </p>
    <p v-if="issued.lender.status === 'suspended'" class="muted small">
      This lender is still suspended and cannot sign in until you reactivate them.
    </p>
    <div class="form-actions end">
      <button type="button" class="btn primary" @click="emit('done')">Done</button>
    </div>
  </AppDialog>
</template>
