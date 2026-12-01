import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { matterNotes } from '../../../../db/schema'

const Params = z.object({ id: z.string().uuid(), noteId: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id, noteId } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const [before] = await tx.delete(matterNotes).where(and(eq(matterNotes.id, noteId), eq(matterNotes.matterId, id))).returning()
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Note not found' })
    await audit(event, { action: 'matter_note.deleted', entity: 'matter_note', entityId: noteId, before }, tx)
    return { ok: true }
  })
})
