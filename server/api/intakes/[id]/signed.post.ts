import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { intakes } from '../../../db/schema'
import { isOpenStage } from '#shared/intake'

const Params = z.object({ id: z.string().uuid() })
const Body = z.object({ fileId: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/), fileName: z.string().max(500) })

/** Marks the letter signed with the signed copy found in Drive. The prospect moves to Ready to open. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { fileId, fileName } = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const { intake: before } = await loadIntake(db, id)
  if (!isOpenStage(before.stage)) throw createError({ statusCode: 409, statusMessage: 'This prospect is closed.' })
  const now = new Date()
  const [after] = await db.update(intakes).set({
    signedFileId: fileId, signedFileName: fileName,
    letterSentAt: before.letterSentAt ?? before.letterMadeAt ?? now,
    letterSignedAt: before.letterSignedAt ?? now,
    stage: 'ready', updatedAt: now
  }).where(eq(intakes.id, id)).returning()
  await audit(event, { action: 'intake.letter_signed', entity: 'intake', entityId: id, userId: user.id, before, after })
  return after
})
