import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { intakes } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Asks Confido whether the retainer has been paid. It is recorded in trust when the client is opened. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const { intake } = await loadIntake(db, id)
  if (!intake.retainerLinkId) return intake
  const c = await loadConfido(db)
  if (!c.apiKey) throw createError({ statusCode: 409, statusMessage: 'Confido is not connected.' })
  const paid = await retainerPaid(confidoApi(c.apiKey, c.settings.environment), intake.retainerLinkId)
  if (paid.cents === intake.retainerPaidCents) return intake
  const [after] = await db.update(intakes).set({ retainerPaidCents: paid.cents, retainerPaidOn: paid.on, updatedAt: new Date() }).where(eq(intakes.id, id)).returning()
  await audit(event, { action: 'intake.retainer_paid', entity: 'intake', entityId: id, after: paid })
  return after
})
