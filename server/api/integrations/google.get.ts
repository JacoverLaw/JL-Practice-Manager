/** What the settings screen needs to show. Never returns the client secret or tokens. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { row, secrets, options } = await loadGoogle(useDb())
  return {
    configured: !!secrets?.clientId,
    connected: !!secrets?.refreshToken,
    hasDrive: googleHasDrive(secrets),
    accountLabel: row?.accountLabel ?? null,
    connectedAt: row?.connectedAt ?? null,
    redirectUri: googleSettings().redirectUri,
    options
  }
})
