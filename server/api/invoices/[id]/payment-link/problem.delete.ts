import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { paymentLinks } from '../../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Clears the warnings about returned, refunded or extra online payments once they have been dealt with. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const cleared = await useDb().update(paymentLinks).set({ problem: null, updatedAt: new Date() }).where(eq(paymentLinks.invoiceId, id)).returning()
  await audit(event, { action: 'invoice.payment_link_problem_cleared', entity: 'invoice', entityId: id, before: cleared.map(c => c.problem).filter(Boolean) })
  return { ok: true }
})
