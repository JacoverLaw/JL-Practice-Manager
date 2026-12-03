/** Disconnects Gmail and Calendar and forgets the client ID, secret and tokens. Time already captured stays. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const { secrets } = await loadGoogle(db)
  const token = secrets?.refreshToken ?? secrets?.accessToken
  if (token && !process.env.JLPM_GOOGLE_URL) {
    // Best effort: ask Google to revoke access. Local removal happens regardless.
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(8000)
    }).catch(() => {})
  }
  await forgetGoogle(db)
  await audit(event, { action: 'integration.disconnected', entity: 'integration', entityId: 'google' })
  return { ok: true }
})
