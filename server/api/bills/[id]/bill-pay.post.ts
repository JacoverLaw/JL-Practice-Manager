import { z } from 'zod'
import { BillPayInput } from '#shared/vendorPayments'

const Params = z.object({ id: z.string().uuid() })

/** Asks BILL to pay this bill. It is recorded on the bill when BILL takes the money from the bank. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BillPayInput.parse)
  const db = useDb()
  const order = await sendBillPayment(db, await loadBillCom(db), id, input, user.id)
  await audit(event, { action: 'bill.sent_to_bill', entity: 'bill', entityId: id, after: order })
  return order
})
