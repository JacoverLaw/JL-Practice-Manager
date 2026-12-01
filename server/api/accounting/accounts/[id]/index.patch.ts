import { z } from 'zod'
import { AccountUpdate } from '#shared/accounting'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, AccountUpdate.parse)
  return await useDb().transaction(async (tx) => {
    const { before, after } = await updateAccount(tx, id, input)
    await audit(event, { action: 'account.updated', entity: 'ledger_account', entityId: id, before, after }, tx)
    return after
  })
})
