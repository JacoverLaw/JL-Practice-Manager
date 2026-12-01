import { InvoiceCreate } from '#shared/billing'

/** Starts a draft invoice from everything unbilled on a matter. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const input = await readValidatedBody(event, InvoiceCreate.parse)
  return await useDb().transaction(async (tx) => {
    const inv = await createDraft(tx, input, user.id)
    await audit(event, { action: 'invoice.drafted', entity: 'invoice', entityId: inv.id, after: inv }, tx)
    return inv
  })
})
