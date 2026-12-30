<!-- Adds a borrower, shows their temporary password once, then goes to their page. -->
<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Borrower, ResetBorrowerPasswordResponse } from '../../shared/api'
import AppDialog from '../components/AppDialog.vue'
import BorrowerForm from '../components/BorrowerForm.vue'
import BorrowerResetDialog from '../components/BorrowerResetDialog.vue'
import DiscardDialog from '../components/DiscardDialog.vue'
import TemporaryPasswordDialog from '../components/TemporaryPasswordDialog.vue'
import { askBeforeLeaving, keepPageWhile } from '../leaveGuard'
import { session } from '../session'

type Dialog =
  | { kind: 'password'; title: string; issued: ResetBorrowerPasswordResponse }
  | { kind: 'exists'; borrower: Borrower }
  | { kind: 'reset'; borrower: Borrower }

const router = useRouter()
// Held, so that it does not vanish from the dialog if the session ends behind it.
const lenderCode = session.user && !session.user.mustChangePassword && session.user.role === 'lender' ? session.user.lenderCode : ''

const busy = ref(false)
// Apart from `busy`, so that the form behind the reset dialog does not look like it is saving.
const resetting = ref(false)
const dialog = ref<Dialog | null>(null)
/** Something is typed in the form. */
const typed = ref(false)
/** The borrower exists, so there is nothing left on the form to lose. */
let saved = false

keepPageWhile(() => busy.value || resetting.value || dialog.value?.kind === 'password')
// After the hold above: a save on its way is waited for, not asked about.
const { asking, keep, discard } = askBeforeLeaving(
  () => !saved && typed.value,
  () => busy.value || resetting.value,
)

/** The Worker's answer to the form: the borrower was added, now or by an earlier try. */
function added(next: Dialog) {
  saved = true
  dialog.value = next
}

/** Replaces the form in the history, so that Back does not come to it again. */
function open(id: number) {
  dialog.value = null
  void router.replace({ name: 'borrower-detail', params: { id } })
}

const toList = () => void router.push({ name: 'borrowers' })
</script>

<template>
  <div class="head-title">
    <p class="crumb"><RouterLink :to="{ name: 'borrowers' }">Borrowers</RouterLink></p>
    <h1 tabindex="-1">Add borrower</h1>
  </div>

  <div class="panel panel-pad narrow">
    <BorrowerForm
      v-model:busy="busy"
      v-model:changed="typed"
      @cancel="toList"
      @created="added({ kind: 'password', title: 'Borrower added', issued: $event })"
      @already-created="added({ kind: 'exists', borrower: $event })"
    />
  </div>

  <TemporaryPasswordDialog
    v-if="dialog?.kind === 'password'"
    :title="dialog.title"
    :name="dialog.issued.borrower.name"
    :email="dialog.issued.borrower.email"
    :code="lenderCode"
    :issued="dialog.issued"
    @done="open(dialog.issued.borrower.id)"
  >
    They sign in with the lender code, their email and this password, then choose their own.
  </TemporaryPasswordDialog>
  <AppDialog v-else-if="dialog?.kind === 'exists'" title="This borrower was already added" @close="open(dialog.borrower.id)">
    <p>
      An earlier try added <strong class="break">{{ dialog.borrower.name }}</strong> (<span class="break">{{
        dialog.borrower.email
      }}</span>). Anything you changed on the form since then was not saved. The temporary password cannot be shown again:
      reset it to get one you can hand over.
    </p>
    <div class="form-actions end">
      <button type="button" class="btn" @click="open(dialog.borrower.id)">Open borrower</button>
      <button type="button" class="btn primary" data-autofocus @click="dialog = { kind: 'reset', borrower: dialog.borrower }">
        Reset password
      </button>
    </div>
  </AppDialog>
  <BorrowerResetDialog
    v-else-if="dialog?.kind === 'reset'"
    v-model:busy="resetting"
    :borrower="dialog.borrower"
    @close="open(dialog.borrower.id)"
    @reset="dialog = { kind: 'password', title: 'New temporary password', issued: $event }"
  />
  <DiscardDialog v-if="asking" @keep="keep" @discard="discard">This borrower has not been saved.</DiscardDialog>
</template>
