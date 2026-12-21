import { z } from 'zod'

const Query = z.object({ currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/) })

/** Today's rate from Wise for estimating a foreign invoice in dollars. Null when Wise is not connected, so the rate is typed instead. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { currency } = await getValidatedQuery(event, Query.parse)
  const c = await loadWise(useDb())
  if (!c.secrets) return { rate: null, at: null, source: null }
  const { api } = wiseSession(c)
  try {
    return { ...await wiseRate(api, currency), source: 'Wise' }
  }
  catch {
    return { rate: null, at: null, source: null }
  }
})
