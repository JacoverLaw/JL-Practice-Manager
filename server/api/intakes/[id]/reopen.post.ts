import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { intakes } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Puts a prospect who was not hired back on the board, for when they come back. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  return await db.transaction(async (tx) => {
    const { intake } = await loadIntake(tx, id)
    if (intake.stage !== 'not_hired' && intake.stage !== 'declined') {
      throw createError({ statusCode: 409, statusMessage: 'Only a prospect who was not hired can be reopened' })
    }
    // Time has passed, so the conflict check is reviewed again.
    const [after] = await tx.update(intakes).set({
      stage: intake.letterSentAt ? 'engagement' : (intake.consultAt ? 'consult' : 'inquiry'),
      closedAt: null,
      closedReason: null,
      conflictClearedAt: null,
      conflictClearedBy: null,
      updatedAt: new Date()
    }).where(eq(intakes.id, id)).returning()
    await audit(event, { action: 'intake.reopened', entity: 'intake', entityId: id, before: intake, after }, tx)
    return after!
  })
})
