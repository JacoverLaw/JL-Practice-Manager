import { BankListQuery } from '#shared/bank'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const filter = await getValidatedQuery(event, BankListQuery.parse)
  return await listBankTransactions(useDb(), filter)
})
