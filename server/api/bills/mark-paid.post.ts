import { MarkBillsPaidInput } from '#shared/bills'

/** Marks several bills paid with one payment that has not reached the bank feed yet. Nothing posts until its bank line is matched. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const input = await readValidatedBody(event, MarkBillsPaidInput.parse)
  return await useDb().transaction(async (tx) => {
    const marked = await markBillsPaid(tx, input)
    for (const b of marked) await audit(event, { action: 'bill.marked_paid', entity: 'bill', entityId: b.id, after: { markedPaidOn: b.markedPaidOn, markedPaidFrom: b.markedPaidFrom } }, tx)
    return { count: marked.length }
  })
})
