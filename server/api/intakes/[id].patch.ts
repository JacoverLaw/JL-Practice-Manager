import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { contacts, intakes } from '../../db/schema'
import { IntakeUpdateInput, isOpenStage, touchesConflict } from '#shared/intake'

const Params = z.object({ id: z.string().uuid() })

/**
 * Edits a prospect. A change to any name the conflict check searched (other
 * parties, marks, the contact person) undoes the clearance, so the check has
 * to be run and reviewed again before the client can be opened.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, IntakeUpdateInput.parse)
  const db = useDb()

  return await db.transaction(async (tx) => {
    const { intake: before } = await loadIntake(tx, id)
    if (!isOpenStage(before.stage)) throw createError({ statusCode: 409, statusMessage: 'This prospect is closed. Reopen it to make changes.' })
    if (input.personId) {
      const [p] = await tx.select({ companyId: contacts.companyId }).from(contacts).where(eq(contacts.id, input.personId)).limit(1)
      if (!p || p.companyId !== before.contactId) throw createError({ statusCode: 400, statusMessage: 'Choose someone at this company' })
    }

    const { letterSent, letterSigned, consultAt, ...rest } = input
    const now = new Date()
    const changes: Partial<typeof intakes.$inferInsert> = { ...rest, updatedAt: now }
    if (consultAt !== undefined) changes.consultAt = consultAt ? new Date(consultAt) : null
    if (letterSent !== undefined) changes.letterSentAt = letterSent ? (before.letterSentAt ?? now) : null
    if (letterSigned !== undefined) {
      changes.letterSignedAt = letterSigned ? (before.letterSignedAt ?? now) : null
      if (letterSigned && !before.letterSentAt && letterSent === undefined) changes.letterSentAt = now
    }
    // The board follows the letter: out for signature, then ready to open.
    if (input.stage === undefined) {
      if (changes.letterSignedAt) changes.stage = 'ready'
      else if (changes.letterSentAt && (before.stage === 'inquiry' || before.stage === 'consult')) changes.stage = 'engagement'
      else if (changes.consultAt && before.stage === 'inquiry') changes.stage = 'consult'
    }
    if (touchesConflict(input) && before.conflictClearedAt) {
      changes.conflictClearedAt = null
      changes.conflictClearedBy = null
    }

    const [after] = await tx.update(intakes).set(changes).where(eq(intakes.id, id)).returning()
    await audit(event, { action: 'intake.updated', entity: 'intake', entityId: id, before, after, userId: user.id }, tx)
    return after!
  })
})
