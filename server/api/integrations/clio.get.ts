/** What the settings screen needs to show. Never returns the key, secret or tokens. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { row, secrets } = await loadClio()
  return {
    configured: !!secrets?.clientId,
    connected: !!secrets?.accessToken,
    accountLabel: row?.accountLabel ?? null,
    connectedAt: row?.connectedAt ?? null,
    redirectUri: clioSettings().redirectUri
  }
})
