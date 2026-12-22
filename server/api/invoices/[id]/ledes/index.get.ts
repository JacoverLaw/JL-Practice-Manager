import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** The invoice as its LEDES file will describe it, for choosing codes and checking before download. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await loadLedesInvoice(useDb(), id)
})
