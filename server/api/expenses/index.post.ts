import { expenses } from '../../db/schema'
import { ExpenseInput } from '#shared/time'

export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const input = await readValidatedBody(event, ExpenseInput.parse)
  const db = useDb()
  await requireMatter(db, input.matterId)
  if (input.vendorId) await assertContactsExist(db, [input.vendorId])

  return await db.transaction(async (tx) => {
    const [row] = await tx.insert(expenses).values({ ...input, userId: user.id }).returning()
    await audit(event, { action: 'expense.created', entity: 'expense', entityId: row!.id, after: row }, tx)
    return row!
  })
})
