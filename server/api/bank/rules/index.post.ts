import { BankRuleInput } from '#shared/bank'

/** Adds a rule, then refreshes the suggestions on lines waiting for review. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const body = await readValidatedBody(event, BankRuleInput.parse)
  return await useDb().transaction(async (tx) => {
    const { after } = await saveRule(tx, null, body)
    await audit(event, { action: 'bank.rule_added', entity: 'bank_rule', entityId: after.id, after }, tx)
    return after
  })
})
