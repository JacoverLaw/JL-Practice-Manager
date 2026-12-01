import { z } from 'zod'
import { BankReconcileInput } from '#shared/bank'

const Params = z.object({ id: z.string().uuid() })

/** How a statement compares with the books on a date, and the reconciliations already recorded. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await getValidatedQuery(event, BankReconcileInput.parse)
  const db = useDb()
  return { view: await reconcileBank(db, id, input), history: await listBankReconciliations(db, id) }
})
