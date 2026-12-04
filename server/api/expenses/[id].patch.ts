import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { expenses } from '../../db/schema'
import { ExpenseUpdate } from '#shared/time'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { bill: asBill, fileIds, ...input } = await readValidatedBody(event, ExpenseUpdate.parse)
  if (asBill) await requireArea(event, 'accounting')
  const db = useDb()
  if (input.matterId) await requireMatter(db, input.matterId)
  if (input.vendorId) await assertContactsExist(db, [input.vendorId])

  return await db.transaction(async (tx) => {
    const [before] = await tx.select().from(expenses).where(eq(expenses.id, id)).for('update').limit(1)
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Expense not found' })
    // An invoiced expense can still become a bill to pay (the vendor may not be paid yet), as long as nothing on it changes.
    const changed = (Object.keys(input) as (keyof typeof input)[]).some(k => input[k] !== undefined && input[k] !== before[k])
    if (before.invoiceId && changed) throw createError({ statusCode: 409, statusMessage: 'This entry is on an invoice. Change it from the invoice, or take it off the invoice first.' })
    let after = before
    if (changed) {
      after = (await tx.update(expenses).set({ ...input, updatedAt: new Date() }).where(eq(expenses.id, id)).returning())[0]!
      await syncBillFromExpense(tx, after)
      await audit(event, { action: 'expense.updated', entity: 'expense', entityId: id, before, after }, tx)
    }
    await attachExpenseFiles(tx, id, fileIds ?? [])
    if (asBill) {
      const bill = await billForExpense(tx, id, asBill, user.id)
      await audit(event, { action: 'bill.created', entity: 'bill', entityId: bill.id, after: { ...bill, fromExpense: id } }, tx)
    }
    return after
  })
})
