import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const { before, bill } = await voidBill(tx, id)
    await audit(event, { action: 'bill.voided', entity: 'bill', entityId: id, before, after: bill }, tx)
    return bill
  })
})
