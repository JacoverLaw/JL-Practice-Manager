import { expenses } from '../../db/schema'
import { ExpenseInput } from '#shared/time'

export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { bill: asBill, fileIds, ...input } = await readValidatedBody(event, ExpenseInput.parse)
  if (asBill) await requireArea(event, 'accounting')
  const db = useDb()
  await requireMatter(db, input.matterId)
  if (input.vendorId) await assertContactsExist(db, [input.vendorId])

  return await db.transaction(async (tx) => {
    const [row] = await tx.insert(expenses).values({ ...input, userId: user.id }).returning()
    await attachExpenseFiles(tx, row!.id, fileIds)
    await audit(event, { action: 'expense.created', entity: 'expense', entityId: row!.id, after: row }, tx)
    if (asBill) {
      const bill = await billForExpense(tx, row!.id, asBill, user.id)
      await audit(event, { action: 'bill.created', entity: 'bill', entityId: bill.id, after: { ...bill, fromExpense: row!.id } }, tx)
    }
    return row!
  })
})
