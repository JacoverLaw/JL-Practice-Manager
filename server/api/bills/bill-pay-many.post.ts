import { BillPayManyInput } from '#shared/vendorPayments'

/** Asks BILL to pay several bills at once. Each is recorded when BILL takes the money from the bank. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const input = await readValidatedBody(event, BillPayManyInput.parse)
  const db = useDb()
  const orders = await sendBillPayments(db, await loadBillCom(db), input, user.id)
  for (const o of orders) await audit(event, { action: 'bill.sent_to_bill', entity: 'bill', entityId: o.billId, after: o })
  return { count: orders.length, payments: new Set(orders.map(o => o.externalId)).size }
})
