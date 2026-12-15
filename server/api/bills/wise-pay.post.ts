import { WisePayManyInput } from '#shared/vendorPayments'

/** Pays several bills of one vendor with one Wise transfer, from the USD balance, at the quote shown. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { billIds, ...input } = await readValidatedBody(event, WisePayManyInput.parse)
  const db = useDb()
  const orders = await sendWiseTransfer(db, await loadWise(db), billIds, input, user.id)
  for (const o of orders) await audit(event, { action: 'bill.paid_with_wise', entity: 'bill', entityId: o.billId, after: o })
  return { count: orders.length, problem: orders.find(o => o.problem)?.problem ?? null }
})
