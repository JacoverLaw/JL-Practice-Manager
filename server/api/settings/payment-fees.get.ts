/** What the bank and BILL charge per vendor payment, and whether a client's share is passed on. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  return await loadPaymentFees(useDb())
})
