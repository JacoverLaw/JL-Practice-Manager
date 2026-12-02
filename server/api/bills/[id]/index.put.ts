import { z } from 'zod'
import { BillInput } from '#shared/bills'

const Params = z.object({ id: z.string().uuid() })

/**
 * Replaces an unpaid bill. A bill that was at BILL is removed there first and
 * added again as changed, so BILL never holds the old amounts.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BillInput.parse)
  const db = useDb()
  const c = await loadBillCom(db)
  const { wasAtBill } = await releaseFromBill(db, c, id, 'edit')
  const bill = await db.transaction(async (tx) => {
    const { before, bill } = await saveBill(tx, id, input, user.id)
    await audit(event, { action: 'bill.updated', entity: 'bill', entityId: id, before, after: { ...bill, lines: input.lines } }, tx)
    return bill
  })
  if (!wasAtBill) return bill
  try {
    await sendBillToBill(db, c, id)
    return bill
  }
  catch (e: any) {
    // The change is saved; only the copy at BILL is missing, and the bill window offers to add it again.
    return { ...bill, billProblem: `Saved, but BILL did not take the changed bill: ${e?.statusMessage ?? e?.message ?? 'unknown error'}. Add it again from Pay with BILL.` }
  }
})
