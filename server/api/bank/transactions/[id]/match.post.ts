import { z } from 'zod'
import { BankMatchInput } from '#shared/bank'

const Params = z.object({ id: z.string().uuid() })

/** Ties a bank line to entries already in the books. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { lineIds } = await readValidatedBody(event, BankMatchInput.parse)
  return await useDb().transaction(async (tx) => {
    const row = await matchToBooks(tx, id, lineIds, user.id)
    await audit(event, { action: 'bank.matched', entity: 'bank_transaction', entityId: id, after: { lineIds } }, tx)
    return row
  })
})
