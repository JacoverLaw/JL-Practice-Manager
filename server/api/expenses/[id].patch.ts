import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { expenses } from '../../db/schema'
import { ExpenseUpdate } from '#shared/time'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, ExpenseUpdate.parse)
  const db = useDb()
  if (input.matterId) await requireMatter(db, input.matterId)
  if (input.vendorId) await assertContactsExist(db, [input.vendorId])

  return await db.transaction(async (tx) => {
    const [before] = await tx.select().from(expenses).where(eq(expenses.id, id)).for('update').limit(1)
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Expense not found' })
    if (before.invoiceId) throw createError({ statusCode: 409, statusMessage: 'This entry is on an invoice. Change it from the invoice, or take it off the invoice first.' })
    const [after] = await tx.update(expenses).set({ ...input, updatedAt: new Date() }).where(eq(expenses.id, id)).returning()
    await syncBillFromExpense(tx, after!)
    await audit(event, { action: 'expense.updated', entity: 'expense', entityId: id, before, after }, tx)
    return after!
  })
})
