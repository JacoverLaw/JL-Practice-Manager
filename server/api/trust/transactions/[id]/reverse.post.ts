import { z } from 'zod'
import { TrustReverseInput } from '#shared/trust'

const Params = z.object({ id: z.string().uuid() })

/** Undoes a trust entry made by mistake. Both rows stay on the ledger. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'trust')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { reason } = await readValidatedBody(event, TrustReverseInput.parse)
  return await useDb().transaction(async (tx) => {
    const row = await reverseTrust(tx, id, reason, user.id)
    await audit(event, { action: 'trust.reversed', entity: 'matter', entityId: row.matterId, after: row }, tx)
    return row
  })
})
