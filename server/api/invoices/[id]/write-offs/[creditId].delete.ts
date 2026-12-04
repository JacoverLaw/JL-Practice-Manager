import { z } from 'zod'

const Params = z.object({ id: z.string().uuid(), creditId: z.string().uuid() })

/** Takes back a write-off made here, so the amount is owed again. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id, creditId } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const { credit, invoice } = await removeWriteOff(tx, id, creditId)
    await audit(event, { action: 'invoice.write_off_removed', entity: 'invoice', entityId: id, before: credit }, tx)
    return invoice
  })
})
