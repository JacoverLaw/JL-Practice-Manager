/** Disconnects from Clio and forgets the key, secret and tokens. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { secrets } = await loadClio()
  if (secrets?.accessToken) {
    // Best effort: tell Clio to revoke the token. Local removal happens regardless.
    await fetch(`${clioSettings().baseUrl}/oauth/deauthorize`, {
      method: 'POST',
      body: new URLSearchParams({ token: secrets.accessToken }),
      signal: AbortSignal.timeout(8000)
    }).catch(() => {})
  }
  await saveClio(null, { accountLabel: null, connectedAt: null })
  await audit(event, { action: 'integration.disconnected', entity: 'integration', entityId: 'clio' })
  return { ok: true }
})
