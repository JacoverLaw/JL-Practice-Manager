import { z } from 'zod'
import { BillPaymentInput } from '#shared/bills'

const Params = z.object({ id: z.string().uuid() })

/** Records a payment of a bill and enters it in the books. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BillPaymentInput.parse)
  return await useDb().transaction(async (tx) => {
    const { payment, bill } = await payBill(tx, id, input, user.id)
    await audit(event, { action: 'bill.paid', entity: 'bill', entityId: id, after: payment }, tx)
    return bill
  })
})
