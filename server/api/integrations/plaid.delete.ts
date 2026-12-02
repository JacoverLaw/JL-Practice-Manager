import { plaidItems } from '../../db/schema'

/** Disconnects every bank from Plaid (so billing stops) and forgets the keys. Lines already brought in stay. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const p = await loadPlaid(db)
  const api = p.keys ? plaidApi(p.keys, p.settings.environment) : null
  const warnings: string[] = []
  for (const item of await db.select({ id: plaidItems.id }).from(plaidItems)) {
    const r = await removeItem(db, api, item.id)
    if (r.warning) warnings.push(r.warning)
  }
  await forgetPlaid(db)
  await audit(event, { action: 'integration.removed', entity: 'integration', entityId: 'plaid' })
  return { ok: true, warnings }
})
