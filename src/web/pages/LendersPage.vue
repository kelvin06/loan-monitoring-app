<!-- The admin's home: the lenders, their borrower count and loan totals, and what can be done with them. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import type { LenderSummary, ResetLenderPasswordResponse } from '../../shared/api'
import { getLenders } from '../api'
import AppDialog from '../components/AppDialog.vue'
import DiscardDialog from '../components/DiscardDialog.vue'
import LenderConfirmDialog, { type LenderAction } from '../components/LenderConfirmDialog.vue'
import LenderFormDialog from '../components/LenderFormDialog.vue'
import TemporaryPasswordDialog from '../components/TemporaryPasswordDialog.vue'
import { calendarDate } from '../format'
import { askBeforeLeaving, keepPageWhile } from '../leaveGuard'
import { lenderFigures, putLender, type LenderRow } from '../lenderRows'
import { lostSession } from '../lostSession'
import { session, showToast } from '../session'

type Dialog =
  | { kind: 'add' }
  | { kind: 'edit'; lender: LenderSummary }
  | { kind: 'confirm'; action: LenderAction; lender: LenderSummary }
  | { kind: 'password'; title: string; issued: ResetLenderPasswordResponse }
  | { kind: 'exists'; lender: LenderSummary }

const router = useRouter()
const heading = useTemplateRef<HTMLElement>('heading')
const addButton = useTemplateRef<HTMLButtonElement>('addButton')

const email = computed(() => (session.user && !session.user.mustChangePassword && session.user.role === 'admin' ? session.user.email : ''))

/** Null until a list has been loaded. */
const lenders = ref<LenderRow[] | null>(null)
/** The Manila day the totals are for. */
const asOf = ref('')
const anyUnavailable = computed(() => !!lenders.value?.some((lender) => lender.totals === null))
const loading = ref(false)
const loadError = ref('')
let latest = 0
// A page that has been left says nothing: after a sign out, its "sign in again" is no news.
onUnmounted(() => latest++)

/** `quiet` refreshes a list already on screen, and leaves it there if that fails. */
async function load(quiet = false) {
  const call = ++latest
  // The error stays on screen while trying again, so that its button keeps the focus.
  if (!quiet) loading.value = true
  const result = await getLenders()
  // A later call has taken over.
  if (call !== latest) return
  loading.value = false
  if (result.ok) {
    lenders.value = result.data.lenders
    asOf.value = result.data.asOf
    loadError.value = ''
    return
  }
  // A refresh behind an open dialog must not move the person away: it may be showing a password.
  if (quiet && dialog.value) return
  if (await lostSession(result, router)) return
  if (!lenders.value) loadError.value = result.message
}

async function retry() {
  if (loading.value) return
  await load()
  if (loadError.value) return
  // The button that had focus is gone.
  await nextTick()
  heading.value?.focus()
}

onMounted(() => load())

const dialog = ref<Dialog | null>(null)
/** A dialog's request is on its way. */
const saving = ref(false)
/** The add or edit dialog holds something that is not saved. */
const edited = ref(false)
/** That dialog was asked to close with it. */
const closing = ref(false)
let opener: HTMLElement | null = null

function open(next: Dialog, event: Event) {
  opener = event.currentTarget as HTMLElement
  edited.value = false
  dialog.value = next
}

async function close() {
  dialog.value = null
  edited.value = false
  closing.value = false
  await nextTick()
  // Focus goes back where it was; the empty list's button is gone once there is a lender.
  if (opener?.isConnected && opener.offsetParent) opener.focus()
  else (addButton.value ?? heading.value)?.focus()
}

/** Puts what the Worker answered in the list at once, then asks for the whole list again. */
function store(lender: LenderSummary) {
  if (lenders.value) putLender(lenders.value, lender)
  // With no list on screen yet, this is a full load.
  void load(!!lenders.value)
}

function issued(title: string, response: ResetLenderPasswordResponse) {
  dialog.value = { kind: 'password', title, issued: response }
  store(response.lender)
}

async function saved(lender: LenderSummary) {
  store(lender)
  showToast(`Changes to ${lender.name} were saved.`)
  await close()
}

async function statusChanged(lender: LenderSummary) {
  store(lender)
  showToast(lender.status === 'suspended' ? `${lender.name} is suspended.` : `${lender.name} is active again.`)
  await close()
}

function alreadyCreated(lender: LenderSummary) {
  dialog.value = { kind: 'exists', lender }
  store(lender)
}

keepPageWhile(() => saving.value || dialog.value?.kind === 'password')
// After the hold above: a save on its way is waited for, not asked about.
const { asking, keep, discard } = askBeforeLeaving(
  () => (dialog.value?.kind === 'add' || dialog.value?.kind === 'edit') && edited.value,
  () => saving.value,
)

/** Cancel or Escape on the add or edit dialog: typed text is not thrown away without asking. */
function askClose() {
  if (edited.value) closing.value = true
  else void close()
}

function keepEditing() {
  closing.value = false
  keep()
}

function discardTyped() {
  // Asked on leaving the page: go. Asked on closing the dialog: close it.
  if (asking.value) return discard()
  void close()
}

const statusAction = (lender: LenderSummary): LenderAction => (lender.status === 'active' ? 'suspend' : 'reactivate')
</script>

<template>
  <div class="head-row">
    <div class="head-title">
      <h1 ref="heading" tabindex="-1">Lenders</h1>
      <p class="muted sub">Signed in as {{ email }}</p>
    </div>
    <button ref="addButton" type="button" class="btn primary" @click="open({ kind: 'add' }, $event)">Add lender</button>
  </div>

  <div v-if="loadError && !lenders" class="note err narrow">
    <div role="alert">
      <h2>Could not load the lenders</h2>
      <p>{{ loadError }}</p>
    </div>
    <button type="button" class="btn" :aria-disabled="loading" @click="retry">
      {{ loading ? 'Trying…' : 'Try again' }}
    </button>
  </div>
  <div v-else-if="loading && !lenders" class="panel skel" aria-busy="true">
    <p class="muted" role="status">Loading lenders…</p>
    <i></i><i></i><i></i><i></i>
  </div>
  <div v-else-if="lenders && !lenders.length" class="panel empty narrow">
    <h2>No lenders yet</h2>
    <p>Add the first lender to give them a sign-in. Their borrower count and loan totals show here.</p>
    <button type="button" class="btn" @click="open({ kind: 'add' }, $event)">Add the first lender</button>
  </div>
  <div v-else-if="lenders">
    <div class="panel lenders-wide">
      <table>
        <caption class="sr">Lenders</caption>
        <thead>
          <tr>
            <th scope="col">Lender</th>
            <th scope="col">Account</th>
            <th scope="col" class="r">Borrowers</th>
            <th scope="col" class="r">Active loans</th>
            <th scope="col" class="r">Principal outstanding</th>
            <th scope="col" class="r">Overdue amount</th>
            <th scope="col"><span class="sr">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="lender in lenders" :key="lender.id">
            <th scope="row" class="break lender-cell">
              {{ lender.name }}
              <div class="small muted">{{ lender.email }}</div>
              <div class="small muted">Code <span class="code-cell">{{ lender.code }}</span></div>
            </th>
            <td>
              <span class="badge" :class="`b-${lender.status}`">{{ lender.status === 'active' ? 'Active' : 'Suspended' }}</span>
            </td>
            <td class="r num">{{ lender.borrowerCount }}</td>
            <td v-for="figure in lenderFigures(lender.totals)" :key="figure.label" class="r num nowrap">
              <template v-if="figure.state === 'missing'">
                <span aria-hidden="true">{{ figure.text }}</span><span class="sr">Not loaded</span>
              </template>
              <span v-else :class="{ unavailable: figure.state === 'unavailable' }">{{ figure.text }}</span>
            </td>
            <td>
              <div class="row-actions end">
                <button type="button" class="btn small" @click="open({ kind: 'edit', lender }, $event)">
                  Edit <span class="sr">{{ lender.name }}</span>
                </button>
                <button type="button" class="btn small" @click="open({ kind: 'confirm', action: 'reset', lender }, $event)">
                  Reset password <span class="sr">of {{ lender.name }}</span>
                </button>
                <button
                  type="button"
                  class="btn small status-btn"
                  :class="{ danger: lender.status === 'active' }"
                  @click="open({ kind: 'confirm', action: statusAction(lender), lender }, $event)"
                >
                  {{ lender.status === 'active' ? 'Suspend' : 'Reactivate' }} <span class="sr">{{ lender.name }}</span>
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <ul class="panel rows lenders-narrow" aria-label="Lenders">
      <li v-for="lender in lenders" :key="lender.id">
        <div class="row-top">
          <h2>{{ lender.name }}</h2>
          <span class="badge" :class="`b-${lender.status}`">{{ lender.status === 'active' ? 'Active' : 'Suspended' }}</span>
        </div>
        <p class="small muted break">{{ lender.email }}</p>
        <dl class="kv">
          <dt>Code</dt>
          <dd class="code-cell">{{ lender.code }}</dd>
          <dt>Borrowers</dt>
          <dd class="num">{{ lender.borrowerCount }}</dd>
          <template v-for="figure in lenderFigures(lender.totals)" :key="figure.label">
            <dt>{{ figure.label }}</dt>
            <dd class="num">
              <template v-if="figure.state === 'missing'">
                <span aria-hidden="true">{{ figure.text }}</span><span class="sr">Not loaded</span>
              </template>
              <span v-else :class="{ unavailable: figure.state === 'unavailable' }">{{ figure.text }}</span>
            </dd>
          </template>
        </dl>
        <div class="row-actions">
          <button type="button" class="btn small" @click="open({ kind: 'edit', lender }, $event)">
            Edit <span class="sr">{{ lender.name }}</span>
          </button>
          <button type="button" class="btn small" @click="open({ kind: 'confirm', action: 'reset', lender }, $event)">
            Reset password <span class="sr">of {{ lender.name }}</span>
          </button>
          <button
            type="button"
            class="btn small"
            :class="{ danger: lender.status === 'active' }"
            @click="open({ kind: 'confirm', action: statusAction(lender), lender }, $event)"
          >
            {{ lender.status === 'active' ? 'Suspend' : 'Reactivate' }} <span class="sr">{{ lender.name }}</span>
          </button>
        </div>
      </li>
    </ul>
    <div class="table-notes small muted">
      <p>
        Totals are as of {{ calendarDate(asOf) }} in Manila. Principal outstanding is the unpaid principal of active
        loans. Overdue amount is the unpaid principal, interest and penalties of overdue instalments.
      </p>
      <p v-if="anyUnavailable">
        Unavailable means that lender's loans could not be calculated. It does not mean zero, and the actions still work.
      </p>
    </div>
  </div>

  <LenderFormDialog
    v-if="dialog?.kind === 'add' || dialog?.kind === 'edit'"
    v-model:busy="saving"
    v-model:changed="edited"
    :lender="dialog.kind === 'edit' ? dialog.lender : undefined"
    @close="askClose"
    @unsure="load(!!lenders)"
    @created="issued('Lender added', $event)"
    @already-created="alreadyCreated"
    @saved="saved"
  />
  <LenderConfirmDialog
    v-else-if="dialog?.kind === 'confirm'"
    v-model:busy="saving"
    :action="dialog.action"
    :lender="dialog.lender"
    @close="close"
    @unsure="load(!!lenders)"
    @changed="statusChanged"
    @reset="issued('New temporary password', $event)"
  />
  <TemporaryPasswordDialog
    v-else-if="dialog?.kind === 'password'"
    :title="dialog.title"
    :name="dialog.issued.lender.name"
    :email="dialog.issued.lender.email"
    :code="dialog.issued.lender.code"
    :issued="dialog.issued"
    @done="close"
  >
    The lender leaves the code empty when signing in; their borrowers type it.
    <template v-if="dialog.issued.lender.status === 'suspended'" #after>
      <p class="muted small">This lender is still suspended and cannot sign in until you reactivate them.</p>
    </template>
  </TemporaryPasswordDialog>
  <AppDialog v-else-if="dialog?.kind === 'exists'" title="This lender was already added" @close="close">
    <p>
      An earlier try added <strong class="break">{{ dialog.lender.name }}</strong> (<span class="break">{{
        dialog.lender.email
      }}</span>, code {{ dialog.lender.code }}). Its temporary password cannot be shown again. Reset the password to get one
      you can hand over.
    </p>
    <div class="form-actions end">
      <button type="button" class="btn" @click="close">Close</button>
      <button
        type="button"
        class="btn primary"
        data-autofocus
        @click="dialog = { kind: 'confirm', action: 'reset', lender: dialog.lender }"
      >
        Reset password
      </button>
    </div>
  </AppDialog>
  <!-- On top of the add or edit dialog, which keeps what was typed. -->
  <DiscardDialog v-if="asking || closing" @keep="keepEditing" @discard="discardTyped">
    What you typed for this lender has not been saved.
  </DiscardDialog>
</template>
