import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Removes a payment recorded by mistake, reversing it in the books and returning trust money to trust. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const { before, invoice } = await removePayment(tx, id, user.id)
    await audit(event, { action: 'payment.removed', entity: 'invoice', entityId: before.invoiceId, before }, tx)
    return invoice
  })
})
