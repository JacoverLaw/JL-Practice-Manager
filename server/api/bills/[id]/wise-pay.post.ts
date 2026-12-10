import { z } from 'zod'
import { WisePayInput } from '#shared/vendorPayments'

const Params = z.object({ id: z.string().uuid() })

/** Pays this bill through Wise now, from the USD balance, at the quote shown. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, WisePayInput.parse)
  const db = useDb()
  const order = await sendWisePayment(db, await loadWise(db), id, input, user.id)
  await audit(event, { action: 'bill.paid_with_wise', entity: 'bill', entityId: id, after: order })
  return order
})
