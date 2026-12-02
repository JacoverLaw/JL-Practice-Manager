/** Forgets the BILL sign-in and settings. Payments already sent stay at BILL; ones still on their way are no longer checked. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  await forgetBillCom(useDb())
  await audit(event, { action: 'integration.removed', entity: 'integration', entityId: 'billcom' })
  return { ok: true }
})
