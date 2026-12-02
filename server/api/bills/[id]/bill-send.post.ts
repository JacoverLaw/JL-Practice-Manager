import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Puts this bill into BILL without paying it, to be paid there. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const r = await sendBillToBill(db, await loadBillCom(db), id)
  if (!r.already) await audit(event, { action: 'bill.added_to_bill', entity: 'bill', entityId: id, after: r })
  return r
})
