/** Checks Confido for new online payments now, instead of waiting for the next automatic check. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  return await runOnlinePaymentSync(user.id)
})
