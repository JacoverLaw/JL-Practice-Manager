import { z } from 'zod'
import { csvMoney } from '#shared/accounting'

const Query = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional(), format: z.enum(['json', 'csv']).default('json') })

/** What each payee was paid in a calendar year, for preparing 1099s. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'reports')
  const q = await getValidatedQuery(event, Query.parse)
  const year = q.year ?? Number(firmToday().slice(0, 4))
  const rows = await payeeTotals(useDb(), year)
  if (q.format !== 'csv') return { year, rows }
  return sendCsv(event, `Payees-${year}`, [
    [`Payments by payee, ${year}`],
    ['Payee', 'Gets a 1099', 'Paid from the bank account', 'Paid by card', 'Payments', 'Address'],
    ...rows.map(r => [r.name, r.vendor1099 ? 'Yes' : '', csvMoney(r.bankCents), csvMoney(r.cardCents), r.count, r.address ?? ''])
  ])
})
