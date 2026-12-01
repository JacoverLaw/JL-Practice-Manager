import { eq } from 'drizzle-orm'
import { invoices } from '../../../db/schema'
import { InvoiceUpdate } from '#shared/billing'
import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Changes a draft's dates, note to the client, or discount. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, InvoiceUpdate.parse)
  return await useDb().transaction(async (tx) => {
    const before = await lockInvoice(tx, id, 'draft')
    await tx.update(invoices).set(input).where(eq(invoices.id, id))
    const after = await recalcInvoice(tx, id)
    await audit(event, { action: 'invoice.updated', entity: 'invoice', entityId: id, before, after }, tx)
    return after
  })
})
