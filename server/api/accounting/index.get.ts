/** The books so far: each account's balance and the latest entries. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const db = useDb()
  const accounts = await accountBalances(db)
  return {
    accounts,
    debitCents: accounts.reduce((n, a) => n + a.debitCents, 0),
    creditCents: accounts.reduce((n, a) => n + a.creditCents, 0),
    entries: await recentEntries(db)
  }
})
