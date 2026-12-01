import { randomBytes } from 'node:crypto'

/** Sends the browser to Clio's approval page. Clio sends it back to /api/clio/callback. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { secrets } = await loadClio()
  if (!secrets?.clientId) throw createError({ statusCode: 409, statusMessage: 'Enter the Clio key and secret first' })

  const { baseUrl, redirectUri } = clioSettings()
  // The callback only works if the browser comes back to the same address it left
  // from, because the sign-in and the state check both ride on that address's cookies.
  const here = getRequestURL(event)
  if (here.host !== new URL(redirectUri).host) {
    throw createError({ statusCode: 409, statusMessage: `Open the app at ${new URL(redirectUri).origin} to connect Clio` })
  }

  const state = randomBytes(24).toString('base64url')
  setCookie(event, 'clio_oauth_state', state, { httpOnly: true, sameSite: 'lax', maxAge: 600, path: '/api/clio' })
  const url = new URL(`${baseUrl}/oauth/authorize`)
  url.search = new URLSearchParams({ response_type: 'code', client_id: secrets.clientId, redirect_uri: redirectUri, state }).toString()
  return sendRedirect(event, url.toString())
})
