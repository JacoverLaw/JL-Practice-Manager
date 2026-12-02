import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Takes a payment back off its bill. One recorded from a bank line is undone on the Bank tab instead. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const { before, bill } = await removeBillPayment(tx, id, user.id)
    await audit(event, { action: 'bill.payment_removed', entity: 'bill', entityId: bill.id, before }, tx)
    return bill
  })
})
