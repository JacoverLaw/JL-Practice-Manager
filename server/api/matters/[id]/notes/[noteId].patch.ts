import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { MatterNoteUpdate } from '#shared/practice'
import { matterNotes } from '../../../../db/schema'

const Params = z.object({ id: z.string().uuid(), noteId: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id, noteId } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, MatterNoteUpdate.parse)
  return await useDb().transaction(async (tx) => {
    const mine = and(eq(matterNotes.id, noteId), eq(matterNotes.matterId, id))
    const [before] = await tx.select().from(matterNotes).where(mine).for('update').limit(1)
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Note not found' })
    const [after] = await tx.update(matterNotes).set({ ...input, updatedAt: new Date() }).where(mine).returning()
    await audit(event, { action: 'matter_note.updated', entity: 'matter_note', entityId: noteId, before, after }, tx)
    return after!
  })
})
