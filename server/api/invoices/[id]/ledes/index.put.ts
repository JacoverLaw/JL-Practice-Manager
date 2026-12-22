import { z } from 'zod'
import { LedesUpdate } from '#shared/ledes'

const Params = z.object({ id: z.string().uuid() })

/** Saves the billing codes and the client's e-billing details. Works on an issued invoice too: no amount changes. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, LedesUpdate.parse)
  return await useDb().transaction(async (tx) => {
    const keep = (i: Awaited<ReturnType<typeof loadLedesInvoice>>) => ({
      client: i.client, clientMatterId: i.clientMatterId,
      lines: i.lines.map(l => ({ id: l.id, taskCode: l.taskCode, activityCode: l.activityCode, expenseCode: l.expenseCode }))
    })
    const before = await loadLedesInvoice(tx, id)
    await saveLedes(tx, id, input)
    const after = await loadLedesInvoice(tx, id)
    await audit(event, { action: 'invoice.ledes_saved', entity: 'invoice', entityId: id, before: keep(before), after: keep(after) }, tx)
    return after
  })
})
