import { z } from 'zod'

const Params = z.object({ id: z.string().uuid(), lineId: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id, lineId } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const after = await removeLine(tx, id, lineId)
    await audit(event, { action: 'invoice.line_removed', entity: 'invoice', entityId: id, before: { lineId } }, tx)
    return after
  })
})
