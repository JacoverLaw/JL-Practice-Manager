import { PlaidSave } from '#shared/bankFeed'

/**
 * Saves the Plaid mode, client ID and secret. New keys are tried against Plaid
 * first, and only kept when Plaid accepts them.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { clientId, secret, ...settings } = await readValidatedBody(event, PlaidSave.parse)
  const db = useDb()
  const before = await loadPlaid(db)
  const keys = {
    clientId: clientId || before.keys?.clientId || '',
    secret: secret || (before.settings.environment === settings.environment ? before.keys?.secret : '') || ''
  }
  if (!keys.clientId) throw createError({ statusCode: 400, statusMessage: 'Paste the client ID from the Plaid dashboard (Developers, Keys).' })
  if (!keys.secret) throw createError({ statusCode: 400, statusMessage: `Paste the ${settings.environment === 'sandbox' ? 'Sandbox' : 'Production'} secret from the Plaid dashboard. Each mode has its own.` })
  try {
    await checkPlaidKeys(plaidApi(keys, settings.environment))
  }
  catch (e) {
    throw asHttp(e)
  }
  const changed = !!clientId || !!secret || before.settings.environment !== settings.environment
  await savePlaid(db, settings, changed ? keys : undefined)
  // The audit entry records what changed, never the keys.
  await audit(event, { action: 'integration.saved', entity: 'integration', entityId: 'plaid', before: before.settings, after: { ...settings, newKeys: changed } })
  return { ok: true }
})
