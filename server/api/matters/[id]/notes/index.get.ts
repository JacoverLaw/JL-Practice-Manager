import { z } from 'zod'
import { desc, eq } from 'drizzle-orm'
import { matterNotes, users } from '../../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** A matter's notes: pinned first, then newest. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const rows = await useDb().select({
    id: matterNotes.id, notedOn: matterNotes.notedOn, subject: matterNotes.subject, body: matterNotes.body, pinned: matterNotes.pinned,
    createdAt: matterNotes.createdAt, updatedAt: matterNotes.updatedAt, author: users.name
  }).from(matterNotes).leftJoin(users, eq(users.id, matterNotes.userId))
    .where(eq(matterNotes.matterId, id))
    .orderBy(desc(matterNotes.pinned), desc(matterNotes.notedOn), desc(matterNotes.createdAt)).limit(1000)
  return { rows }
})
