<script setup lang="ts">
import { nextTick, reactive, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import { HOME_TITLES } from '../access'
import { changePassword } from '../api'
import FormField from '../components/FormField.vue'
import { changeErrors, type ChangeFields, type Errors } from '../forms'
import { session, showToast, signedIn, signedOut } from '../session'

const router = useRouter()
const formElement = useTemplateRef<HTMLFormElement>('formElement')

// Read once: saving turns a forced change into an ordinary one just before the page is left.
const user = session.user
const temporary = !!user?.mustChangePassword
const email = user && !user.mustChangePassword ? user.email : ''
const home = user ? { name: user.role, title: HOME_TITLES[user.role] } : null

const form = reactive<ChangeFields>({ currentPassword: '', newPassword: '', repeatPassword: '' })
const errors = ref<Errors<keyof ChangeFields>>({})
const failure = ref('')
const busy = ref(false)

async function focusProblem() {
  await nextTick()
  const root = formElement.value
  ;(root?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? root?.querySelector<HTMLElement>('.note'))?.focus()
}

async function submit() {
  if (busy.value) return
  failure.value = ''
  errors.value = changeErrors(form, temporary)
  if (Object.keys(errors.value).length) return focusProblem()

  busy.value = true
  const result = await changePassword({ currentPassword: form.currentPassword, newPassword: form.newPassword })
  busy.value = false

  if (result.ok) {
    signedIn(result.data.user)
    showToast('Your password was changed.')
    await router.replace({ name: 'root' })
    return
  }
  if (result.code === 'unauthorized') {
    signedOut(result.message)
    await router.replace({ name: 'sign-in' })
    return
  }
  if (result.code === 'wrong_password') errors.value = { currentPassword: result.message }
  else if (result.code === 'password_length' || result.code === 'password_unchanged') {
    errors.value = { newPassword: result.message }
  } else failure.value = result.message
  await focusProblem()
}
</script>

<template>
  <div class="stack" :class="temporary ? 'signin' : 'narrow'">
    <div>
      <p v-if="!temporary && home" class="crumb">
        <RouterLink :to="{ name: home.name }">{{ home.title }}</RouterLink>
      </p>
      <h1 tabindex="-1">{{ temporary ? 'Choose a new password' : 'Change password' }}</h1>
      <p class="muted sub">
        {{
          temporary
            ? 'Your password is temporary. Set your own to continue.'
            : 'Changing it signs you out everywhere else you are signed in.'
        }}
      </p>
    </div>
    <form ref="formElement" class="panel panel-pad" novalidate @submit.prevent="submit">
      <div v-if="failure" class="note err form-note" role="alert" tabindex="-1">{{ failure }}</div>
      <!-- Tells password managers which login the new password belongs to. -->
      <input
        v-if="email"
        class="sr"
        type="text"
        name="username"
        autocomplete="username"
        :value="email"
        readonly
        tabindex="-1"
        aria-hidden="true"
      />
      <FormField
        id="current-password"
        v-model="form.currentPassword"
        type="password"
        :label="temporary ? 'Temporary password' : 'Current password'"
        autocomplete="current-password"
        :error="errors.currentPassword"
        :readonly="busy"
      />
      <FormField
        id="new-password"
        v-model="form.newPassword"
        type="password"
        label="New password"
        :hint="`10 to 128 characters, not the same as your ${temporary ? 'temporary' : 'current'} one.`"
        autocomplete="new-password"
        :error="errors.newPassword"
        :readonly="busy"
      />
      <FormField
        id="repeat-password"
        v-model="form.repeatPassword"
        type="password"
        label="New password again"
        autocomplete="new-password"
        :error="errors.repeatPassword"
        :readonly="busy"
      />
      <div class="form-actions">
        <button type="submit" class="btn primary" :class="{ wide: temporary }" :aria-disabled="busy">
          {{ busy ? 'Saving…' : 'Save new password' }}
        </button>
        <RouterLink v-if="!temporary && home" class="btn" :to="{ name: home.name }">Cancel</RouterLink>
      </div>
    </form>
  </div>
</template>
