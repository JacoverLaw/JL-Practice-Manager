import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { conflictChecks, intakes } from '../../../db/schema'
import { IntakeClearInput, isOpenStage } from '#shared/intake'

const Params = z.object({ id: z.string().uuid() })

/** Records that the latest conflict check was reviewed and shows no conflict. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { notes } = await readValidatedBody(event, IntakeClearInput.parse)
  const db = useDb()

  return await db.transaction(async (tx) => {
    const { intake, check, terms } = await loadIntake(tx, id)
    if (!isOpenStage(intake.stage)) throw createError({ statusCode: 409, statusMessage: 'This prospect is closed' })
    if (!check || !checkCoversTerms(check, terms)) {
      throw createError({ statusCode: 409, statusMessage: 'The names changed since the last search. Run the conflict check again.' })
    }
    const now = new Date()
    if (notes) await tx.update(conflictChecks).set({ notes }).where(eq(conflictChecks.id, check.id))
    const [after] = await tx.update(intakes).set({ conflictClearedAt: now, conflictClearedBy: user.id, updatedAt: now }).where(eq(intakes.id, id)).returning()
    await audit(event, { action: 'intake.conflict_cleared', entity: 'intake', entityId: id, after: { checkId: check.id, matchCount: check.matchCount, notes } }, tx)
    return after!
  })
})
