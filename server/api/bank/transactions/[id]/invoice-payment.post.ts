import { z } from 'zod'
import { BankInvoicePaymentInput } from '#shared/bank'

const Params = z.object({ id: z.string().uuid() })

/** Records a deposit as payment of one or more unpaid invoices and ties the deposit to those payments. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BankInvoicePaymentInput.parse)
  return await useDb().transaction(async (tx) => {
    const result = await payInvoicesFromBank(tx, id, input, user.id)
    for (const p of result.paid) {
      await audit(event, { action: 'payment.recorded', entity: 'invoice', entityId: p.invoiceId, after: { paymentId: p.paymentId, amountCents: p.amountCents, method: input.method, bankTransactionId: id } }, tx)
    }
    await audit(event, { action: 'bank.invoice_payment', entity: 'bank_transaction', entityId: id, after: { invoices: result.paid.map(p => ({ invoiceId: p.invoiceId, amountCents: p.amountCents })) } }, tx)
    return result.row
  })
})
