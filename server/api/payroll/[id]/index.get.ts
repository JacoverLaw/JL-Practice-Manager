import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await loadPayrollRun(useDb(), id)
})
