import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Voids an unpaid bill. A payment scheduled at BILL is cancelled and the bill removed there first. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  await releaseFromBill(db, await loadBillCom(db), id, 'void')
  return await db.transaction(async (tx) => {
    const { before, bill } = await voidBill(tx, id)
    await audit(event, { action: 'bill.voided', entity: 'bill', entityId: id, before, after: bill }, tx)
    return bill
  })
})
