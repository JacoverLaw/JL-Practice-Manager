/** What the settings screen needs to show. Never returns the secret or access tokens. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const p = await loadPlaid(db)
  return {
    configured: !!p.keys,
    clientIdHint: p.keys ? `…${p.keys.clientId.slice(-4)}` : null,
    connectedAt: p.connectedAt,
    settings: p.settings,
    connections: await listConnections(db)
  }
})
