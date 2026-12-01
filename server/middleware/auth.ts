/** Every API route requires a session, except sign-in and the health check. */
const PUBLIC = ['/api/auth/login', '/api/health', '/api/_auth/session']

export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname
  if (!path.startsWith('/api/')) return
  if (PUBLIC.some(p => path === p || path.startsWith(p + '/'))) return
  await requireUserSession(event)
})
