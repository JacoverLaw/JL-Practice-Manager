/** Whether document scanning has a key. Never returns the key itself. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const s = await loadScanner(useDb())
  return { connected: !!s.apiKey, keyHint: s.apiKey ? `…${s.apiKey.slice(-4)}` : null, connectedAt: s.connectedAt }
})
