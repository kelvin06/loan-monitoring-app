// Keeps a page while leaving it would lose something: a save on its way or a password on screen that
// cannot be shown again (held until it is over), or typed changes (the person is asked).
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { session } from './session'

/** Call in a page's setup. `holding` is asked at the moment someone tries to leave. */
export function keepPageWhile(holding: () => boolean) {
  // With the session over there is nothing left to keep.
  const stay = () => !!session.user && holding()

  // Back, Forward and links. The second is for a jump from one borrower to another.
  onBeforeRouteLeave(() => !stay())
  onBeforeRouteUpdate(() => !stay())

  // Reload and closing the tab: the browser asks first.
  const warn = (event: BeforeUnloadEvent) => {
    if (stay()) event.preventDefault()
  }
  onMounted(() => addEventListener('beforeunload', warn))
  onBeforeUnmount(() => removeEventListener('beforeunload', warn))
}

// Set by the open page that has something to ask about.
let beforeSignOut: (() => Promise<boolean>) | null = null

/** Sign out is not a move between pages, so it asks here first. False means stay signed in. */
export const mayLeave = () => beforeSignOut?.() ?? Promise.resolve(true)

/**
 * Call in a page's setup, for a form whose typed changes would be lost by leaving. While `asking`,
 * the page shows the question and answers it with `keep` or `discard`. While `saving`, Sign out waits;
 * pair it with `keepPageWhile` to hold the page as well.
 */
export function askBeforeLeaving(unsaved: () => boolean, saving: () => boolean) {
  const router = useRouter()
  const role = useRoute().meta.role
  // Where this page is in the history, to tell Back and Forward from a link.
  const here: number = history.state?.position ?? 0
  const answer = shallowRef<((discard: boolean) => void) | null>(null)
  let discarding = false

  // Once the session no longer allows this page, the changes cannot be saved, so they are not kept.
  const atRisk = () => {
    const user = session.user
    return !!user && !user.mustChangePassword && user.role === role && unsaved()
  }

  function ask(then: (discard: boolean) => void) {
    answer.value?.(false)
    answer.value = then
  }

  function reply(discard: boolean) {
    const then = answer.value
    answer.value = null
    then?.(discard)
  }

  // The move is refused at once, which puts the address back, and made again if the person says so.
  // Waiting inside the guard instead would leave the address wrong after a second press of Back.
  onBeforeRouteLeave((to) => {
    if (discarding || !atRisk()) return true
    const steps = (history.state?.position ?? here) - here
    ask((discard) => {
      if (!discard) return
      discarding = true
      const done = router.afterEach(() => {
        done()
        discarding = false
      })
      if (steps) router.go(steps)
      else void router.push(to.fullPath)
    })
    return false
  })

  const signOutCheck = () => {
    if (saving()) return Promise.resolve(false)
    return atRisk() ? new Promise<boolean>(ask) : Promise.resolve(true)
  }

  // Reload and closing the tab: only the browser's own question is possible.
  const warn = (event: BeforeUnloadEvent) => {
    if (atRisk()) event.preventDefault()
  }

  onMounted(() => {
    beforeSignOut = signOutCheck
    addEventListener('beforeunload', warn)
  })
  onBeforeUnmount(() => {
    if (beforeSignOut === signOutCheck) beforeSignOut = null
    removeEventListener('beforeunload', warn)
  })

  return { asking: computed(() => !!answer.value), keep: () => reply(false), discard: () => reply(true) }
}
