import { BankAcceptInput } from '#shared/bank'

/** Posts each chosen line to the account its rule suggests. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { ids } = await readValidatedBody(event, BankAcceptInput.parse)
  return await useDb().transaction(async (tx) => {
    const result = await acceptSuggestions(tx, ids, user.id)
    await audit(event, { action: 'bank.accepted', entity: 'bank_transaction', after: result }, tx)
    return result
  })
})
