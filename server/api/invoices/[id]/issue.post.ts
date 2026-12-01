import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

const Body = z.object({ today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })

/** Issues a draft: assigns its number and freezes it. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  // The browser says what "today" is, so the invoice date follows the office's time zone, not the server's.
  const { today } = await readValidatedBody(event, Body.parse)
  return await useDb().transaction(async (tx) => {
    const after = await issueInvoice(tx, id, today)
    await audit(event, { action: 'invoice.issued', entity: 'invoice', entityId: id, after }, tx)
    return after
  })
})
