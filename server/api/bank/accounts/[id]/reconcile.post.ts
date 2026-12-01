import { z } from 'zod'
import { BankReconcileInput } from '#shared/bank'

const Params = z.object({ id: z.string().uuid() })

/** Records a reconciliation that agrees. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BankReconcileInput.parse)
  return await useDb().transaction(async (tx) => {
    const row = await completeBankReconciliation(tx, id, input, user.id)
    await audit(event, { action: 'bank.reconciled', entity: 'bank_account', entityId: id, after: { statementDate: row.statementDate, statementBalanceCents: row.statementBalanceCents } }, tx)
    return { id: row.id }
  })
})
