import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

const Body = z.object({ reason: z.string().trim().min(1, 'Say why the invoice is being voided').max(500) })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { reason } = await readValidatedBody(event, Body.parse)
  return await useDb().transaction(async (tx) => {
    const after = await voidInvoice(tx, id, reason)
    await audit(event, { action: 'invoice.voided', entity: 'invoice', entityId: id, after }, tx)
    return after
  })
})
