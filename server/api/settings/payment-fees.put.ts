import { PaymentFees } from '#shared/vendorPayments'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const fees = await readValidatedBody(event, PaymentFees.parse)
  const db = useDb()
  const before = await loadPaymentFees(db)
  await putSetting(db, 'payment_fees', fees)
  await audit(event, { action: 'settings.payment_fees', entity: 'setting', entityId: 'payment_fees', before, after: fees })
  return fees
})
