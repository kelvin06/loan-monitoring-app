// Who is signed in, as last told by the Worker. The session itself is a cookie the app cannot read.
import { reactive } from 'vue'
import type { SessionUser } from '../shared/api'
import { getMe } from './api'
import { forgetBorrowerSearch } from './borrowerList'
import { forgetLoanSearch } from './loanViews'

export const session = reactive({
  /** `error`: the Worker could not say whether anyone is signed in. */
  status: 'loading' as 'loading' | 'ready' | 'error',
  user: null as SessionUser | null,
  error: '',
  checking: false,
  /**
   * The email typed at sign-in. The Worker does not give it while a password is temporary, and a
   * password manager needs it then. Held in memory only, so it is gone after a reload.
   */
  typedEmail: '',
  /** Why the person was sent to the sign-in page, for that page to show. */
  signInNotice: '',
  /** A short confirmation shown at the bottom of the screen. */
  toast: '',
})

let pending: Promise<void> | null = null

async function load() {
  session.checking = true
  const result = await getMe()
  session.checking = false
  if (result.ok || result.code === 'unauthorized') {
    session.user = result.ok ? result.data.user : null
    session.status = 'ready'
  } else {
    session.error = result.message
    session.status = 'error'
  }
}

/** Asks who is signed in; callers that arrive while it is being asked share the answer. */
export function loadSession(): Promise<void> {
  pending ??= load().finally(() => (pending = null))
  return pending
}

export function signedIn(user: SessionUser) {
  session.user = user
  session.status = 'ready'
  session.signInNotice = ''
}

export function signedOut(notice = '') {
  session.user = null
  session.typedEmail = ''
  session.signInNotice = notice
  session.toast = ''
  forgetBorrowerSearch()
  forgetLoanSearch()
}

let toastTimer: ReturnType<typeof setTimeout> | undefined

export function showToast(text: string) {
  clearTimeout(toastTimer)
  session.toast = text
  toastTimer = setTimeout(() => (session.toast = ''), 5000)
}
