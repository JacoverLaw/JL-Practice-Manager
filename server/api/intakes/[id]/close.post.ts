import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { intakes } from '../../../db/schema'
import { IntakeCloseInput, isOpenStage } from '#shared/intake'

const Params = z.object({ id: z.string().uuid() })

/** Closes a prospect who did not hire the firm, or whom the firm turned down. The contact stays. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, IntakeCloseInput.parse)
  const db = useDb()
  return await db.transaction(async (tx) => {
    const { intake } = await loadIntake(tx, id)
    if (!isOpenStage(intake.stage)) throw createError({ statusCode: 409, statusMessage: 'This prospect is already closed' })
    const now = new Date()
    const [after] = await tx.update(intakes).set({ stage: input.outcome, closedReason: input.reason, closedAt: now, updatedAt: now }).where(eq(intakes.id, id)).returning()
    await audit(event, { action: 'intake.closed', entity: 'intake', entityId: id, before: intake, after }, tx)
    return after!
  })
})
