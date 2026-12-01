import { InvoiceLineUpdate } from '#shared/billing'
import { z } from 'zod'

const Params = z.object({ id: z.string().uuid(), lineId: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id, lineId } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, InvoiceLineUpdate.parse)
  return await useDb().transaction(async (tx) => {
    const after = await updateLine(tx, id, lineId, input)
    await audit(event, { action: 'invoice.line_updated', entity: 'invoice', entityId: id, after: { lineId, ...input } }, tx)
    return after
  })
})
