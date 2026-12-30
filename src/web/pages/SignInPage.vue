<script setup lang="ts">
import { nextTick, reactive, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import { signIn } from '../api'
import FormField from '../components/FormField.vue'
import { signInErrors, signInFailure, type Errors, type SignInFields } from '../forms'
import { session, signedIn } from '../session'

const router = useRouter()
const formElement = useTemplateRef<HTMLFormElement>('formElement')

const form = reactive<SignInFields>({ lenderCode: '', email: '', password: '' })
const errors = ref<Errors<keyof SignInFields>>({})
const failure = ref('')
const busy = ref(false)

/** Moves focus to the first field to fix, or else to the message about the whole form. */
async function focusProblem() {
  await nextTick()
  const root = formElement.value
  ;(root?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? root?.querySelector<HTMLElement>('.note'))?.focus()
}

async function submit() {
  if (busy.value) return
  failure.value = ''
  session.signInNotice = ''
  errors.value = signInErrors(form)
  if (Object.keys(errors.value).length) return focusProblem()

  busy.value = true
  const result = await signIn({ lenderCode: form.lenderCode.trim(), email: form.email.trim(), password: form.password })
  busy.value = false
  if (!result.ok) {
    failure.value = signInFailure(result, !!form.lenderCode.trim())
    return focusProblem()
  }
  session.typedEmail = form.email.trim()
  signedIn(result.data.user)
  // The router sends each person on to their own page.
  await router.replace({ name: 'root' })
}
</script>

<template>
  <div class="signin stack">
    <div>
      <h1 tabindex="-1">Sign in</h1>
      <p class="muted sub">Borrowers also need their lender’s code.</p>
    </div>
    <p v-if="session.signInNotice" class="note" role="status">{{ session.signInNotice }}</p>
    <form ref="formElement" class="panel panel-pad" novalidate @submit.prevent="submit">
      <div v-if="failure" class="note err form-note" role="alert" tabindex="-1">{{ failure }}</div>
      <FormField
        id="lender-code"
        v-model="form.lenderCode"
        label="Lender code"
        note="borrowers only"
        hint="6 characters, from your lender. Lenders and the administrator leave it empty."
        autocomplete="off"
        autocapitalize="characters"
        spellcheck="false"
        :readonly="busy"
      />
      <FormField
        id="email"
        v-model="form.email"
        type="email"
        label="Email"
        autocomplete="username"
        :error="errors.email"
        :readonly="busy"
      />
      <FormField
        id="password"
        v-model="form.password"
        type="password"
        label="Password"
        autocomplete="current-password"
        :error="errors.password"
        :readonly="busy"
      />
      <button type="submit" class="btn primary wide" :aria-disabled="busy">
        {{ busy ? 'Signing in…' : 'Sign in' }}
      </button>
    </form>
  </div>
</template>
