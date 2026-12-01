import { z } from 'zod'

const Body = z.object({
  clientId: z.string().trim().min(8, 'Paste the app key from Clio').max(200),
  clientSecret: z.string().trim().min(8, 'Paste the app secret from Clio').max(200)
})

/** Saves the Clio app key and secret, encrypted. Any existing connection is dropped. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, Body.parse)
  await saveClio({ clientId: body.clientId, clientSecret: body.clientSecret }, { accountLabel: null, connectedAt: null })
  // The audit entry records that the keys changed, never their values.
  await audit(event, { action: 'integration.keys_saved', entity: 'integration', entityId: 'clio' })
  return { ok: true }
})
