import { canAccess, type Area } from '#shared/roles'

/** Pages every signed-in user may open, whatever their role. */
const OPEN_TO_ALL = ['/settings', '/settings/security']

/** Sends signed-out visitors to sign-in, and keeps each role inside its areas. */
export default defineNuxtRouteMiddleware((to) => {
  const { loggedIn, user } = useUserSession()

  if (to.path === '/login') {
    return loggedIn.value ? navigateTo('/') : undefined
  }
  if (!loggedIn.value || !user.value) {
    return navigateTo({ path: '/login', query: to.path === '/' ? {} : { next: to.fullPath } })
  }
  if (OPEN_TO_ALL.includes(to.path)) return

  // A page with no declared area is treated as off-limits to restricted roles.
  const area = (to.meta.area as Area | undefined) ?? findNavEntry(to.path)?.area
  if (!area || !canAccess(user.value.role, area)) {
    const home = user.value.role === 'accountant' ? '/accounting' : '/'
    return to.path === home ? undefined : navigateTo(home)
  }
})
