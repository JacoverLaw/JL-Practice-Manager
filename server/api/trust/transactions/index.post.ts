import { TrustEntryInput } from '#shared/trust'

/** Records a deposit into trust or a payment out of it. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'trust')
  const input = await readValidatedBody(event, TrustEntryInput.parse)
  return await useDb().transaction(async (tx) => {
    const row = await recordTrust(tx, input, user.id)
    await audit(event, { action: `trust.${input.kind}`, entity: 'matter', entityId: input.matterId, after: row }, tx)
    return row
  })
})
