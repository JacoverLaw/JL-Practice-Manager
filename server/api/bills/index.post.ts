import { BillInput } from '#shared/bills'

export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const input = await readValidatedBody(event, BillInput.parse)
  return await useDb().transaction(async (tx) => {
    const { bill } = await saveBill(tx, null, input, user.id)
    await audit(event, { action: 'bill.created', entity: 'bill', entityId: bill.id, after: { ...bill, lines: input.lines } }, tx)
    return bill
  })
})
