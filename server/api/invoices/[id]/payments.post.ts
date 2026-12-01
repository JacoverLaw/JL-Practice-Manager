import { payments } from '../../../db/schema'
import { PaymentInput } from '#shared/billing'
import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/**
 * Records money received against an issued invoice and enters it in the
 * books. "From trust" also takes the amount out of the matter's trust money.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, PaymentInput.parse)
  return await useDb().transaction(async (tx) => {
    const inv = await lockInvoice(tx, id, 'open')
    const balance = inv.totalCents - inv.paidCents
    if (input.amountCents > balance) {
      throw createError({ statusCode: 400, statusMessage: balance > 0 ? 'That is more than the balance due on this invoice.' : 'This invoice is already paid in full.' })
    }
    let payment
    if (input.method === 'trust') {
      payment = await payInvoiceFromTrust(tx, id, input, user.id)
    }
    else {
      const journalEntryId = await postPaymentEntry(tx, {
        invoiceId: id, date: input.receivedOn, amountCents: input.amountCents, label: `invoice ${inv.number ?? ''}`.trim(), matterId: inv.matterId, clientId: inv.clientId
      }, user.id)
      ;[payment] = await tx.insert(payments).values({ ...input, invoiceId: id, journalEntryId, createdBy: user.id }).returning()
    }
    const after = await recalcInvoice(tx, id)
    await audit(event, { action: 'payment.recorded', entity: 'invoice', entityId: id, after: payment }, tx)
    return after
  })
})
