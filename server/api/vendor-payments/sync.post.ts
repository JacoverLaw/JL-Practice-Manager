/** Checks BILL and Wise for payments that have gone out now, instead of waiting for the next automatic check. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  return await runVendorPaymentSync()
})
