// What a page does when a request shows that the person may no longer be where they are.
import type { Router } from 'vue-router'
import type { ApiFailure } from './api'
import { loadSession, signedOut } from './session'

/** True if the failure was about the session or the role, and the person has been sent elsewhere. */
export async function lostSession({ code }: ApiFailure, router: Router): Promise<boolean> {
  if (code === 'unauthorized') {
    signedOut('Your session ended. Sign in again.')
    await router.replace({ name: 'sign-in' })
    return true
  }
  if (code === 'password_change_required' || code === 'forbidden') {
    // Ask who is signed in now, then let the router's access check move them.
    await loadSession()
    await router.replace({ path: router.currentRoute.value.fullPath, force: true })
    return true
  }
  return false
}
