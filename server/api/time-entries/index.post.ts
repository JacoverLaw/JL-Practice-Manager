import { timeEntries } from '../../db/schema'
import { TimeEntryInput } from '#shared/time'

export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const input = await readValidatedBody(event, TimeEntryInput.parse)
  const db = useDb()
  const matter = await requireMatter(db, input.matterId)

  return await db.transaction(async (tx) => {
    const [row] = await tx.insert(timeEntries).values({
      ...input,
      userId: user.id,
      rateCents: input.rateCents === undefined ? await defaultRateCents(tx, matter) : input.rateCents
    }).returning()
    await audit(event, { action: 'time_entry.created', entity: 'time_entry', entityId: row!.id, after: row }, tx)
    return row!
  })
})
