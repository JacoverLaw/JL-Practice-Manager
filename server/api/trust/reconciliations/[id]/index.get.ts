import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'trust')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await loadReconciliation(useDb(), id)
})
