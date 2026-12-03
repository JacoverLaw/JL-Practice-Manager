import { GoogleKeysInput } from '#shared/timeCapture'

/** Saves the Google OAuth client ID and secret, encrypted. Any existing connection is dropped. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, GoogleKeysInput.parse)
  await saveGoogle(useDb(), { clientId: body.clientId, clientSecret: body.clientSecret }, { accountLabel: null, connectedAt: null })
  await audit(event, { action: 'integration.keys_saved', entity: 'integration', entityId: 'google' })
  return { ok: true }
})
