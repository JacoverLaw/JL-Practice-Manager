import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { expenses } from '../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Removes the expense; the audit log keeps a full copy of what was deleted. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)

  return await useDb().transaction(async (tx) => {
    const [before] = await tx.delete(expenses).where(eq(expenses.id, id)).returning()
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Expense not found' })
    await audit(event, { action: 'expense.deleted', entity: 'expense', entityId: id, before }, tx)
    return { ok: true }
  })
})
