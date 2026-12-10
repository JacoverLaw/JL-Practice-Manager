/** Whether "Pay with Wise" is offered on an expense. Asks nothing of Wise. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const c = await loadWise(useDb())
  return { connected: !!c.secrets, ready: wiseReady(c) }
})
