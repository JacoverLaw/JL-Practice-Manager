import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Discards a draft; its time and expenses go back to unbilled. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const before = await deleteDraft(tx, id)
    await audit(event, { action: 'invoice.draft_discarded', entity: 'invoice', entityId: id, before }, tx)
    return { ok: true }
  })
})
