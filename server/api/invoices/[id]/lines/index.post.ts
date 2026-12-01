import { invoiceLines } from '../../../../db/schema'
import { InvoiceLineCreate } from '#shared/billing'
import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Adds a fee or a credit to a draft by hand. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, InvoiceLineCreate.parse)
  if (input.kind === 'flat_fee' && input.amountCents < 0) throw createError({ statusCode: 400, statusMessage: 'A fee cannot be negative. Add a credit instead.' })
  return await useDb().transaction(async (tx) => {
    await lockInvoice(tx, id, 'draft')
    const [line] = await tx.insert(invoiceLines).values({ ...input, invoiceId: id }).returning()
    const after = await recalcInvoice(tx, id)
    await audit(event, { action: 'invoice.line_added', entity: 'invoice', entityId: id, after: line }, tx)
    return after
  })
})
