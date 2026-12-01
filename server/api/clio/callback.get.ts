import { timingSafeEqual } from 'node:crypto'

const done = (event: Parameters<typeof sendRedirect>[0], result: string) =>
  sendRedirect(event, `/settings/integrations?clio=${encodeURIComponent(result)}`)

/** Where Clio returns the browser after approval. Finishes the connection. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const query = getQuery(event)
  const expected = getCookie(event, 'clio_oauth_state') ?? ''
  deleteCookie(event, 'clio_oauth_state', { path: '/api/clio' })

  if (query.error) return done(event, 'declined')
  const state = typeof query.state === 'string' ? query.state : ''
  const code = typeof query.code === 'string' ? query.code : ''
  const sameState = expected.length > 0 && state.length === expected.length && timingSafeEqual(Buffer.from(state), Buffer.from(expected))
  if (!sameState || !code) return done(event, 'mismatch')

  const { secrets } = await loadClio()
  if (!secrets?.clientId) return done(event, 'mismatch')

  try {
    await saveClio(await clioToken(secrets, { code }))
    const me = await clioFetch<{ data: { name?: string, email?: string } }>('/users/who_am_i.json', { fields: 'id,name,email' })
    await saveClio((await loadClio()).secrets, { accountLabel: me.data.name || me.data.email || 'Connected', connectedAt: new Date() })
    await audit(event, { action: 'integration.connected', entity: 'integration', entityId: 'clio', after: { account: me.data.name ?? null } })
    return done(event, 'connected')
  }
  catch {
    // Leave the key and secret in place so the user can simply try again.
    await saveClio({ clientId: secrets.clientId, clientSecret: secrets.clientSecret }, { accountLabel: null, connectedAt: null })
    return done(event, 'failed')
  }
})
