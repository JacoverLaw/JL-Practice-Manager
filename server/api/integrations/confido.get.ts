/** What the settings screen needs to show. Never returns the API key itself. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const c = await loadConfido(useDb())
  return {
    connected: !!c.apiKey,
    ready: confidoReady(c),
    // Enough of the key to recognise it; the key says whether it is a sandbox one.
    keyHint: c.apiKey ? `…${c.apiKey.slice(-4)}` : null,
    firmName: c.accountLabel,
    connectedAt: c.connectedAt,
    settings: c.settings
  }
})
