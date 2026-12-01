import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { timeEntries } from '../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Removes the entry; the audit log keeps a full copy of what was deleted. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)

  return await useDb().transaction(async (tx) => {
    const [current] = await tx.select({ invoiceId: timeEntries.invoiceId }).from(timeEntries).where(eq(timeEntries.id, id)).for('update').limit(1)
    if (current?.invoiceId) throw createError({ statusCode: 409, statusMessage: 'This entry is on an invoice. Change it from the invoice, or take it off the invoice first.' })
    const [before] = await tx.delete(timeEntries).where(eq(timeEntries.id, id)).returning()
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Time entry not found' })
    await audit(event, { action: 'time_entry.deleted', entity: 'time_entry', entityId: id, before }, tx)
    return { ok: true }
  })
})
