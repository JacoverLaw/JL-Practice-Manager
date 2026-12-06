import { timingSafeEqual } from 'node:crypto'

const done = (event: Parameters<typeof sendRedirect>[0], result: string) =>
  sendRedirect(event, `/settings/integrations?i=google&google=${encodeURIComponent(result)}`)

/** Where Google returns the browser after approval. Finishes the connection. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const query = getQuery(event)
  const expected = getCookie(event, 'google_oauth_state') ?? ''
  deleteCookie(event, 'google_oauth_state', { path: '/api/google' })

  if (query.error) return done(event, 'declined')
  const state = typeof query.state === 'string' ? query.state : ''
  const code = typeof query.code === 'string' ? query.code : ''
  const sameState = expected.length > 0 && state.length === expected.length && timingSafeEqual(Buffer.from(state), Buffer.from(expected))
  if (!sameState || !code) return done(event, 'mismatch')

  // Gmail and Calendar are both needed; Google lets the person untick either one. Drive is optional.
  const granted = String(query.scope ?? '').split(' ')
  if (!REQUIRED_SCOPES.every(s => granted.includes(s))) return done(event, 'partial')

  const { secrets } = await loadGoogle(db)
  if (!secrets?.clientId) return done(event, 'mismatch')
  try {
    const connected = { ...await googleToken(secrets, { code, redirectUri: googleSettings().redirectUri }), scopes: granted.filter(Boolean) }
    if (!connected.refreshToken) return done(event, 'no-refresh')
    await saveGoogle(db, connected)
    const profile = await googleApi(db)<{ emailAddress?: string }>('/gmail/v1/users/me/profile')
    await saveGoogle(db, connected, { accountLabel: profile.emailAddress ?? 'Connected', connectedAt: new Date() })
    await audit(event, { action: 'integration.connected', entity: 'integration', entityId: 'google', after: { account: profile.emailAddress ?? null } })
    return done(event, granted.includes(DRIVE_SCOPE) ? 'connected' : 'no-drive')
  }
  catch {
    await saveGoogle(db, { clientId: secrets.clientId, clientSecret: secrets.clientSecret }, { accountLabel: null, connectedAt: null })
    return done(event, 'failed')
  }
})
