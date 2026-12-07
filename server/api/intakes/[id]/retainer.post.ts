import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { intakes } from '../../../db/schema'
import { RetainerInput } from '#shared/intakeLetters'
import { isOpenStage } from '#shared/intake'

const Params = z.object({ id: z.string().uuid() })

/** Makes (or changes the amount of) the Confido page where the prospect pays the retainer into trust. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { amountCents } = await readValidatedBody(event, RetainerInput.parse)
  const db = useDb()
  const { intake } = await loadIntake(db, id)
  if (!isOpenStage(intake.stage)) throw createError({ statusCode: 409, statusMessage: 'This prospect is closed.' })
  const c = await loadConfido(db)
  if (!c.apiKey) throw createError({ statusCode: 409, statusMessage: 'Confido is not connected. Connect it under Settings, Integrations.' })
  const link = await retainerLink(db, confidoApi(c.apiKey, c.settings.environment), c.settings, intake, amountCents)
  const [after] = await db.update(intakes).set({ retainerCents: amountCents, retainerLinkId: link.id, retainerLinkUrl: link.url, updatedAt: new Date() }).where(eq(intakes.id, id)).returning()
  await audit(event, { action: 'intake.retainer_link', entity: 'intake', entityId: id, userId: user.id, after: { amountCents, link: link.id } })
  return after
})
