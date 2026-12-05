import { z } from 'zod'
import { BankRuleInput } from '#shared/bank'

const Params = z.object({ id: z.string().uuid() })

/** Changes a rule, then refreshes the suggestions on lines waiting for review. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, BankRuleInput.parse)
  return await useDb().transaction(async (tx) => {
    const { before, after } = await saveRule(tx, id, body)
    await audit(event, { action: 'bank.rule_changed', entity: 'bank_rule', entityId: id, before, after }, tx)
    return after
  })
})
