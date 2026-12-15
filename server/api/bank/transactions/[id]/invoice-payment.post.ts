import { z } from 'zod'
import { BankInvoicePaymentInput } from '#shared/bank'

const Params = z.object({ id: z.string().uuid() })

/** Records a deposit as payment of one or more unpaid invoices and ties the deposit to those payments. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BankInvoicePaymentInput.parse)
  const db = useDb()
  const result = await db.transaction(async (tx) => {
    const result = await payInvoicesFromBank(tx, id, input, user.id)
    for (const p of result.paid) {
      await audit(event, { action: 'payment.recorded', entity: 'invoice', entityId: p.invoiceId, after: { paymentId: p.paymentId, amountCents: p.amountCents, method: input.method, bankTransactionId: id } }, tx)
    }
    for (const w of result.writtenOff) {
      await audit(event, { action: 'invoice.written_off', entity: 'invoice', entityId: w.invoiceId, after: { creditId: w.creditId, amountCents: w.amountCents, reason: input.writeOffReason ?? null, bankTransactionId: id } }, tx)
    }
    await audit(event, { action: 'bank.invoice_payment', entity: 'bank_transaction', entityId: id, after: { invoices: result.paid.map(p => ({ invoiceId: p.invoiceId, amountCents: p.amountCents })), writtenOff: result.writtenOff.map(w => ({ invoiceId: w.invoiceId, amountCents: w.amountCents })) } }, tx)
    return result
  })
  // An invoice settled by a write-off no longer needs its online payment link.
  await closeSettledLinks(db, result.writtenOff.map(w => w.invoiceId))
  return result.row
})
