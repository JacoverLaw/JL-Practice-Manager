import { eq } from 'drizzle-orm'
import { payments } from '../../db/schema'
import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Removes a payment recorded by mistake. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const [before] = await tx.delete(payments).where(eq(payments.id, id)).returning()
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Payment not found' })
    await lockInvoice(tx, before.invoiceId)
    const after = await recalcInvoice(tx, before.invoiceId)
    await audit(event, { action: 'payment.removed', entity: 'invoice', entityId: before.invoiceId, before }, tx)
    return after
  })
})
