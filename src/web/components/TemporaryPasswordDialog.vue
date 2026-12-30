<!--
  For a lender or a borrower: shows the email, lender code and temporary password, the only time the password can be seen. Only Done closes
  it. The password is held in memory only and is gone when this is closed.
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import type { TemporaryPassword } from '../../shared/api'
import { manilaDateTime } from '../format'
import AppDialog from './AppDialog.vue'

defineProps<{
  title: string
  /** Who the details are for, and the email they sign in with. */
  name: string
  email: string
  /** The lender's code. */
  code: string
  issued: TemporaryPassword
}>()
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
      Give <strong class="break">{{ name }}</strong> these details. The password is shown only once: copy it
      before you choose Done.
    </p>
    <dl class="secrets">
      <dt>Email</dt>
      <dd class="break">{{ email }}</dd>
      <dt>Temporary password</dt>
      <dd class="copy-row">
        <code ref="passwordValue" class="secret">{{ issued.temporaryPassword }}</code>
        <button type="button" class="btn small" data-autofocus @click="copy('password', issued.temporaryPassword)">
          {{ copied === 'password' ? 'Copied' : 'Copy' }}<span class="sr"> temporary password</span>
        </button>
      </dd>
      <dt>Lender code</dt>
      <dd class="copy-row">
        <code ref="codeValue" class="secret">{{ code }}</code>
        <button type="button" class="btn small" @click="copy('code', code)">
          {{ copied === 'code' ? 'Copied' : 'Copy' }}<span class="sr"> lender code</span>
        </button>
      </dd>
    </dl>
    <p class="sr" role="status">
      {{ copied === 'password' ? 'Temporary password copied.' : copied === 'code' ? 'Lender code copied.' : '' }}
    </p>
    <p v-if="copyError" class="error" role="alert">{{ copyError }}</p>
    <p class="muted small">
      The password works until {{ manilaDateTime(issued.temporaryPasswordExpiresAt) }} (Manila time).
      <slot />
    </p>
    <slot name="after" />
    <div class="form-actions end">
      <button type="button" class="btn primary" @click="emit('done')">Done</button>
    </div>
  </AppDialog>
</template>
