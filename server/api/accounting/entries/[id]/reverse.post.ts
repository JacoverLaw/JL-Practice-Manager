import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })
const Body = z.object({ reason: z.string().trim().min(1, 'Say why the entry is being reversed').max(300) })

export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { reason } = await readValidatedBody(event, Body.parse)
  return await useDb().transaction(async (tx) => {
    const reversalId = await reverseManualEntry(tx, id, reason, user.id)
    await audit(event, { action: 'journal.reversed', entity: 'journal_entry', entityId: id, after: { reversalId, reason } }, tx)
    return { id: reversalId }
  })
})
