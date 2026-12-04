import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { expenseFiles } from '../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Removes a kept receipt or invoice. The expense itself is not changed. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const [gone] = await useDb().delete(expenseFiles).where(eq(expenseFiles.id, id))
    .returning({ id: expenseFiles.id, expenseId: expenseFiles.expenseId, fileName: expenseFiles.fileName, sizeBytes: expenseFiles.sizeBytes })
  if (!gone) throw createError({ statusCode: 404, statusMessage: 'File not found' })
  if (gone.expenseId) await audit(event, { action: 'expense.file_removed', entity: 'expense', entityId: gone.expenseId, before: gone })
  return { ok: true }
})
