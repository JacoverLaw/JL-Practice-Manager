import { z } from 'zod'

const Query = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() })

/** Each vendor with what is owed now and what was billed and paid in the year. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const q = await getValidatedQuery(event, Query.parse)
  const today = firmToday()
  const year = q.year ?? Number(today.slice(0, 4))
  return { year, rows: await vendorSummaries(useDb(), year, today) }
})
