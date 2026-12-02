import { z } from 'zod'

const Query = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() })

/** Payroll runs for a year with the year's totals, and what the payroll form chooses from. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const q = await getValidatedQuery(event, Query.parse)
  const today = firmToday()
  const year = q.year ?? Number(today.slice(0, 4))
  const db = useDb()
  // What is still owed after the runs: deductions and contributions not paid through Gusto.
  const owed = (await accountTotals(db)).find(a => a.systemKey === 'payroll_liabilities')?.balanceCents ?? 0
  return { year, today, owedCents: owed, ...await listPayrollRuns(db, year), ...await payrollChoices(db) }
})
