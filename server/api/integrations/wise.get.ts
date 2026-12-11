/** What the settings screen needs to show. Never returns the token. Asks Wise for the balance when connected. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const c = await loadWise(db)
  let balanceCents: number | null = null
  let problem: string | null = null
  if (c.secrets && c.settings.profileId && c.settings.balanceId) {
    try {
      const { api, paths } = wiseSession(c)
      balanceCents = (await wiseBalances(api, paths, c.settings.profileId)).find(b => b.id === c.settings.balanceId)?.valueCents ?? null
    }
    catch (e: any) {
      problem = e?.statusMessage ?? e?.message ?? 'Wise could not be reached.'
    }
  }
  const books = c.settings.bankAccountId ? (await listBankAccounts(db)).find(a => a.id === c.settings.bankAccountId) : null
  return {
    connected: !!c.secrets,
    ready: wiseReady(c),
    tokenHint: c.secrets ? `…${c.secrets.token.slice(-4)}` : null,
    accountLabel: c.accountLabel,
    connectedAt: c.connectedAt,
    settings: c.settings,
    balanceCents,
    booksCents: books?.booksCents ?? null,
    booksAccount: books ? `${books.ledgerCode} ${books.name}` : null,
    problem,
    feed: await loadWiseFeed(db)
  }
})
