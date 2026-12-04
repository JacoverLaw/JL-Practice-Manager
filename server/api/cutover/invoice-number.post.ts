/** Continues invoice numbering after the highest number that came from Clio. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  if (user.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can change invoice numbering.' })
  return await useDb().transaction(async (tx) => {
    const before = await peekNextInvoiceNumber(tx)
    const nextNumber = await continueInvoiceNumbers(tx)
    if (nextNumber !== before) await audit(event, { action: 'cutover.invoice_number', entity: 'settings', entityId: 'invoice', before: { nextNumber: before }, after: { nextNumber } }, tx)
    return { nextNumber }
  })
})
