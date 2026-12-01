import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'trust')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const after = await completeReconciliation(tx, id)
    await audit(event, { action: 'trust.reconciliation.completed', entity: 'trust_reconciliation', entityId: id, after }, tx)
    return after
  })
})
