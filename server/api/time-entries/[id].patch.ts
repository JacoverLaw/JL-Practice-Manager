import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { timeEntries } from '../../db/schema'
import { TimeEntryUpdate } from '#shared/time'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, TimeEntryUpdate.parse)
  const db = useDb()

  return await db.transaction(async (tx) => {
    const [before] = await tx.select().from(timeEntries).where(eq(timeEntries.id, id)).for('update').limit(1)
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Time entry not found' })
    if (before.invoiceId) throw createError({ statusCode: 409, statusMessage: 'This entry is on an invoice. Change it from the invoice, or take it off the invoice first.' })

    const set: Partial<typeof timeEntries.$inferInsert> = { ...input, updatedAt: new Date() }
    // Moving the entry to another matter picks up that matter's rate unless one was given.
    if (input.matterId && input.matterId !== before.matterId && input.rateCents === undefined) {
      set.rateCents = await defaultRateCents(tx, await requireMatter(tx, input.matterId))
    }
    const [after] = await tx.update(timeEntries).set(set).where(eq(timeEntries.id, id)).returning()
    await audit(event, { action: 'time_entry.updated', entity: 'time_entry', entityId: id, before, after }, tx)
    return after!
  })
})
