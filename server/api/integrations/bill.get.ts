/** What the settings screen needs to show. Never returns the key, password or trust token. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const c = await loadBillCom(useDb())
  return {
    connected: !!c.secrets,
    ready: billComReady(c),
    keyHint: c.secrets ? `…${c.secrets.devKey.slice(-4)}` : null,
    accountLabel: c.accountLabel,
    connectedAt: c.connectedAt,
    trustedUntil: trustedUntil(c),
    settings: c.settings
  }
})
