import { z } from 'zod'
import { BankBillPaymentInput } from '#shared/bills'

const Params = z.object({ id: z.string().uuid() })

/** Records a withdrawal or card charge as payment of one or more unpaid bills and ties it to those payments. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BankBillPaymentInput.parse)
  return await useDb().transaction(async (tx) => {
    const result = await payBillsFromBank(tx, id, input, user.id)
    for (const p of result.paid) {
      await audit(event, { action: 'bill.paid', entity: 'bill', entityId: p.billId, after: { paymentId: p.paymentId, amountCents: p.amountCents, bankTransactionId: id } }, tx)
    }
    await audit(event, { action: 'bank.bill_payment', entity: 'bank_transaction', entityId: id, after: { bills: result.paid.map(p => ({ billId: p.billId, amountCents: p.amountCents })) } }, tx)
    return result.row
  })
})
