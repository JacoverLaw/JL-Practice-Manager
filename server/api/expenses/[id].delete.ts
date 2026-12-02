import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { expenses } from '../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Removes the expense; the audit log keeps a full copy of what was deleted. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)

  return await useDb().transaction(async (tx) => {
    const [current] = await tx.select({ invoiceId: expenses.invoiceId }).from(expenses).where(eq(expenses.id, id)).for('update').limit(1)
    if (current?.invoiceId) throw createError({ statusCode: 409, statusMessage: 'This entry is on an invoice. Change it from the invoice, or take it off the invoice first.' })
    if (await expenseBill(tx, id)) throw createError({ statusCode: 409, statusMessage: 'This expense is on a bill to pay. Void the bill on Accounting, Bills, which removes the expense too.' })
    const [before] = await tx.delete(expenses).where(eq(expenses.id, id)).returning()
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Expense not found' })
    await audit(event, { action: 'expense.deleted', entity: 'expense', entityId: id, before }, tx)
    return { ok: true }
  })
})
