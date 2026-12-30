import { ClioCostBills } from '#shared/bills'

/** Makes the ticked Clio costs into bills to pay: all of them, or none if one is refused. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { costs } = await readValidatedBody(event, ClioCostBills.parse)
  const db = useDb()
  await assertContactsExist(db, costs.map(c => c.vendorId).filter((v): v is string => !!v))
  return await db.transaction(async (tx) => {
    for (const { expenseId, ...opts } of costs) {
      const bill = await billForExpense(tx, expenseId, { ...opts, accountId: null }, user.id)
      await audit(event, { action: 'bill.created', entity: 'bill', entityId: bill.id, after: { ...bill, fromExpense: expenseId } }, tx)
    }
    return { added: costs.length }
  })
})
