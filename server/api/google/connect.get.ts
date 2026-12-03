import { randomBytes } from 'node:crypto'

/** Sends the browser to Google's approval page. Google sends it back to /api/google/callback. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { secrets } = await loadGoogle(useDb())
  if (!secrets?.clientId) throw createError({ statusCode: 409, statusMessage: 'Enter the Google client ID and secret first' })

  const { redirectUri } = googleSettings()
  // The sign-in and the state check both ride on cookies for the address Google returns to.
  const here = getRequestURL(event)
  if (here.host !== new URL(redirectUri).host) {
    throw createError({ statusCode: 409, statusMessage: `Open the app at ${new URL(redirectUri).origin} to connect Google` })
  }
  const state = randomBytes(24).toString('base64url')
  setCookie(event, 'google_oauth_state', state, { httpOnly: true, sameSite: 'lax', maxAge: 600, path: '/api/google' })
  return sendRedirect(event, googleAuthUrl(secrets.clientId, redirectUri, state))
})
