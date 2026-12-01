import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Throws away a reconciliation that was started but not completed. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'trust')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    await discardReconciliation(tx, id)
    await audit(event, { action: 'trust.reconciliation.discarded', entity: 'trust_reconciliation', entityId: id }, tx)
    return { ok: true }
  })
})
