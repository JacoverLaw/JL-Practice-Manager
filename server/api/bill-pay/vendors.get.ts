import { z } from 'zod'

const Query = z.object({ q: z.string().max(100).default('') })

/** Vendors already at BILL whose name starts with the search, to link a contact to one. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { q } = await getValidatedQuery(event, Query.parse)
  const { api } = await billComSession(await loadBillCom(useDb()))
  return { vendors: await findBillVendors(api, q) }
})
