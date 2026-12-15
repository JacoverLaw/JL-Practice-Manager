import { PayBillsInput } from '#shared/bills'

/** Records one payment that covers several bills and enters each in the books. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const input = await readValidatedBody(event, PayBillsInput.parse)
  return await useDb().transaction(async (tx) => {
    const { paymentGroup, paid } = await payBills(tx, input, user.id)
    for (const p of paid) await audit(event, { action: 'bill.paid', entity: 'bill', entityId: p.billId, after: { ...p.payment, paymentGroup } }, tx)
    return { paymentGroup, count: paid.length }
  })
})
