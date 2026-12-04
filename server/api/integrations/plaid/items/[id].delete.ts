/** Disconnects one bank from Plaid. Lines already brought in stay on the Bank tab. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const id = getRouterParam(event, 'id')!
  const db = useDb()
  const p = await loadPlaid(db)
  const r = await removeItem(db, p.keys ? plaidApi(p.keys, p.settings.environment) : null, id)
  await audit(event, { action: 'bank_feed.disconnected', entity: 'plaid_item', entityId: id })
  return { ok: true, warning: r.warning, removedLines: r.removedLines }
})
