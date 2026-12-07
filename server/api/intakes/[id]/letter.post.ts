import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { intakes } from '../../../db/schema'
import { LetterMakeInput, letterName } from '#shared/intakeLetters'
import { isOpenStage } from '#shared/intake'

const Params = z.object({ id: z.string().uuid() })

/**
 * Makes the engagement letter: a copy of the template in the prospect's own
 * folder under Prospects in Drive, with the fields filled in. Aric then opens
 * it, checks it, and sends it for signature with Google eSignature.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, LetterMakeInput.parse)
  const db = useDb()
  const { intake, contact } = await loadIntake(db, id)
  if (!isOpenStage(intake.stage)) throw createError({ statusCode: 409, statusMessage: 'This prospect is closed.' })
  if (!intake.conflictClearedAt) throw createError({ statusCode: 409, statusMessage: 'Clear the conflict check before making the letter.' })
  const s = await loadLetterSettings(db)
  if (!s.templates.some(t => t.id === input.templateId)) throw createError({ statusCode: 400, statusMessage: 'Choose one of your templates.' })
  const { secrets } = await loadGoogle(db)
  if (!googleHasDrive(secrets)) throw createError({ statusCode: 409, statusMessage: 'Letters need Google connected with Drive ticked. Connect again under Settings, Integrations.' })

  const api = googleApi(db)
  const folder = await intakeFolder(db, api, intake, contact.displayName)
  const now = new Date()
  const doc = await makeLetter(api, input.templateId, folder, letterName(contact.displayName, now), input.values)
  const [after] = await db.update(intakes).set({ letterDocId: doc.id, letterDocName: doc.name, letterMadeAt: now, updatedAt: now }).where(eq(intakes.id, id)).returning()
  await audit(event, { action: 'intake.letter_made', entity: 'intake', entityId: id, userId: user.id, after: { letterDocId: doc.id, name: doc.name, templateId: input.templateId } })
  return { url: docUrl(doc.id), name: doc.name, intake: after }
})
