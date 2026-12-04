/** What the settings screen needs to show. Never returns the secret itself. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const n = await loadNotion(useDb())
  return {
    connected: !!n.token,
    ready: notionReady(n),
    keyHint: n.token ? `…${n.token.slice(-4)}` : null,
    workspace: n.accountLabel,
    connectedAt: n.connectedAt,
    settings: n.settings
  }
})
