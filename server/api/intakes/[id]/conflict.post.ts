import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { conflictChecks, intakes } from '../../../db/schema'
import { IntakeConflictInput, intakeConflictTerms, isOpenStage } from '#shared/intake'

const Params = z.object({ id: z.string().uuid() })

/** Runs the conflict search for a prospect and keeps it, unreviewed, until cleared. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { extraTerms } = await readValidatedBody(event, IntakeConflictInput.parse)
  const db = useDb()

  return await db.transaction(async (tx) => {
    const { intake, contact, person } = await loadIntake(tx, id)
    if (!isOpenStage(intake.stage)) throw createError({ statusCode: 409, statusMessage: 'This prospect is closed' })
    const terms = intakeConflictTerms({ contactName: contact.displayName, personName: person?.displayName, otherParties: intake.otherParties, marks: intake.marks }, extraTerms)
    const selfIds = [contact.id, person?.id].filter((v): v is string => !!v)
    const results = await searchConflicts(tx, terms, selfIds, { selfIntakeId: id })
    const [check] = await tx.insert(conflictChecks).values({
      intakeId: id,
      terms,
      results,
      matchCount: countMatches(results),
      performedBy: user.id
    }).returning()
    // A new search has not been reviewed yet.
    await tx.update(intakes).set({ conflictClearedAt: null, conflictClearedBy: null, updatedAt: new Date() }).where(eq(intakes.id, id))
    return check!
  })
})
