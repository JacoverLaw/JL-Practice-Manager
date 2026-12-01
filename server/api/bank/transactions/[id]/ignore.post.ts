import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })
const Body = z.object({ note: z.string().trim().max(300).nullish() })

/** Sets a bank line aside without entering it in the books. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { note } = await readValidatedBody(event, Body.parse)
  return await useDb().transaction(async (tx) => {
    const row = await ignoreTxn(tx, id, note)
    await audit(event, { action: 'bank.ignored', entity: 'bank_transaction', entityId: id, after: { note } }, tx)
    return row
  })
})
