import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Cancels a payment at BILL that has not started yet. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const order = await cancelBillPayment(db, await loadBillCom(db), id)
  await audit(event, { action: 'bill.bill_payment_canceled', entity: 'bill', entityId: order.billId, after: order })
  return order
})
