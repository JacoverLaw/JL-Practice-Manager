/** The chart of accounts with balances to date, and the latest entries. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const db = useDb()
  const accounts = await accountTotals(db)
  return {
    accounts,
    debitCents: accounts.reduce((n, a) => n + a.debitCents, 0),
    creditCents: accounts.reduce((n, a) => n + a.creditCents, 0),
    entries: await listEntries(db, { limit: 300 }),
    lockedThrough: await lockedThrough(db)
  }
})
