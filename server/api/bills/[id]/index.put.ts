import { z } from 'zod'
import { BillInput } from '#shared/bills'

const Params = z.object({ id: z.string().uuid() })

/** Replaces an unpaid bill. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BillInput.parse)
  return await useDb().transaction(async (tx) => {
    const { before, bill } = await saveBill(tx, id, input, user.id)
    await audit(event, { action: 'bill.updated', entity: 'bill', entityId: id, before, after: { ...bill, lines: input.lines } }, tx)
    return bill
  })
})
