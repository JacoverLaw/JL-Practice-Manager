import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Puts a bank line back in the review list. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const row = await undoTxn(tx, id, user.id)
    await audit(event, { action: 'bank.undone', entity: 'bank_transaction', entityId: id }, tx)
    return row
  })
})
