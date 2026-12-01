import { ReconciliationCreate } from '#shared/trust'

/** Starts reconciling the trust account against a bank statement. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'trust')
  const input = await readValidatedBody(event, ReconciliationCreate.parse)
  return await useDb().transaction(async (tx) => {
    const rec = await startReconciliation(tx, input, user.id)
    await audit(event, { action: 'trust.reconciliation.started', entity: 'trust_reconciliation', entityId: rec.id, after: rec }, tx)
    return rec
  })
})
