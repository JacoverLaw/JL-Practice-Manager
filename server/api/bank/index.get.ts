/** The bank accounts, the saved rules and the chart of accounts to choose from. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const db = useDb()
  return {
    accounts: await listBankAccounts(db),
    /** Per bank account fed by Plaid or Wise: the bank's balance and what is still pending there. */
    feed: { ...await feedForBank(db), ...await wiseFeedForBank(db) },
    rules: await listRules(db),
    ...await bankPickLists(db),
    openInvoices: await openInvoices(db),
    openBills: await openBills(db),
    ledger: (await accountTotals(db)).map(({ id, code, name, type, systemKey, archived }) => ({ id, code, name, type, systemKey, archived }))
  }
})
