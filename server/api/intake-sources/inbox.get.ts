import { z } from 'zod'
import { inArray } from 'drizzle-orm'
import { intakes } from '../../db/schema'

const Query = z.object({ q: z.string().trim().max(200).optional().default('') })

/** Recent mail to the firm, to start a prospect from one. Marks messages already used for a prospect. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { q } = await getValidatedQuery(event, Query.parse)
  const db = useDb()
  const messages = await inboxMessages(googleApi(db), q)
  const used = messages.length
    ? await db.select({ id: intakes.id, gmailMessageId: intakes.gmailMessageId }).from(intakes).where(inArray(intakes.gmailMessageId, messages.map(m => m.id)))
    : []
  const usedBy = new Map(used.map(u => [u.gmailMessageId, u.id]))
  return { messages: messages.map(m => ({ ...m, intakeId: usedBy.get(m.id) ?? null })) }
})
