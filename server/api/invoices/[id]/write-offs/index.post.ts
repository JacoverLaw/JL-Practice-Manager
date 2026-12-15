import { z } from 'zod'
import { WriteOffInput } from '#shared/billing'

const Params = z.object({ id: z.string().uuid() })

/**
 * Writes off part or all of what is still owed on an issued invoice. Nothing
 * is entered in the books: money that never arrived was never income.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, WriteOffInput.parse)
  const db = useDb()
  const invoice = await db.transaction(async (tx) => {
    const { credit, invoice } = await writeOffInvoice(tx, id, { ...input, date: firmToday() }, user.id)
    await audit(event, { action: 'invoice.written_off', entity: 'invoice', entityId: id, after: credit }, tx)
    return invoice
  })
  // Writing off the whole balance leaves an online payment link nothing to ask for.
  await closeSettledLinks(db, [id])
  return invoice
})
