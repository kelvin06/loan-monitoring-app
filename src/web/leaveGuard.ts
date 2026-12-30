// Keeps a page while leaving it would lose something: a save on its way, or a password on screen
// that cannot be shown again.
import { onBeforeUnmount, onMounted } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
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
