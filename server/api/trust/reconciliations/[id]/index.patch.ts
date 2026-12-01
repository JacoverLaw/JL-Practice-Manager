import { z } from 'zod'
import { ReconciliationUpdate } from '#shared/trust'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'trust')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, ReconciliationUpdate.parse)
  return await useDb().transaction(async (tx) => {
    await updateReconciliation(tx, id, input)
    return await loadReconciliation(tx, id)
  })
})
