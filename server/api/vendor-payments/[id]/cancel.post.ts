import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { vendorPaymentOrders } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Cancels a payment at BILL that has not started yet, or a Wise transfer that has not been paid for. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const [found] = await db.select({ provider: vendorPaymentOrders.provider }).from(vendorPaymentOrders).where(eq(vendorPaymentOrders.id, id)).limit(1)
  const order = found?.provider === 'wise'
    ? await cancelWisePayment(db, await loadWise(db), id)
    : await cancelBillPayment(db, await loadBillCom(db), id)
  await audit(event, { action: found?.provider === 'wise' ? 'bill.wise_payment_canceled' : 'bill.bill_payment_canceled', entity: 'bill', entityId: order.billId, after: order })
  return order
})
