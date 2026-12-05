import { BankRuleInput } from '#shared/bank'

/** The lines waiting for review that a rule being drafted would fit. Saves nothing. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  // The account is not needed to test the conditions.
  const body = await readValidatedBody(event, b => BankRuleInput.parse({ accountId: '00000000-0000-4000-8000-000000000000', ...(b as object) }))
  return await linesFittingRule(useDb(), body)
})
