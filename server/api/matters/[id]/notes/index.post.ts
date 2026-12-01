import { z } from 'zod'
import { MatterNoteInput } from '#shared/practice'
import { matterNotes } from '../../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, MatterNoteInput.parse)
  const db = useDb()
  await requireMatter(db, id)
  return await db.transaction(async (tx) => {
    const [row] = await tx.insert(matterNotes).values({ ...input, matterId: id, userId: user.id }).returning()
    await audit(event, { action: 'matter_note.created', entity: 'matter_note', entityId: row!.id, after: row }, tx)
    return row!
  })
})
