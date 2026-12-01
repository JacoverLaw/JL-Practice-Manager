import { AccountCreate } from '#shared/accounting'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const input = await readValidatedBody(event, AccountCreate.parse)
  return await useDb().transaction(async (tx) => {
    const row = await createAccount(tx, input)
    await audit(event, { action: 'account.created', entity: 'ledger_account', entityId: row.id, after: row }, tx)
    return row
  })
})
