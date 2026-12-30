// Which page a person may be on. The Worker is what enforces access; this only keeps the screens
// in step with it.
import type { Role, SessionUser } from '../shared/api'

/** Each role's home page. The route is named after the role. */
export const HOME_TITLES: Record<Role, string> = { admin: 'Lenders', lender: 'Home', borrower: 'My loans' }

/** The name of the route to go to instead of `route`, or null to stay. */
export function redirectFor(route: string, user: SessionUser | null): string | null {
  if (!user) return route === 'sign-in' || route === 'not-found' ? null : 'sign-in'
  if (user.mustChangePassword) return route === 'change-password' ? null : 'change-password'
  if (route === 'sign-in' || route === 'root') return user.role
  return null
}
