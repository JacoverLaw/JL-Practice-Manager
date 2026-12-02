import { BillListQuery } from '#shared/bills'

/** Vendor bills with the totals above the list, and what the bill form chooses from. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const q = await getValidatedQuery(event, BillListQuery.parse)
  const db = useDb()
  return {
    ...await listBills(db, q, firmToday()),
    today: firmToday(),
    sources: await billPaySources(db),
    ...await bankPickLists(db),
    ledger: (await accountTotals(db)).filter(a => !a.archived).map(({ id, code, name, type, systemKey }) => ({ id, code, name, type, systemKey }))
  }
})
