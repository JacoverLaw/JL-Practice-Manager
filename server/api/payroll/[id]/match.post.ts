import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Looks again for the run's withdrawals among bank lines waiting for review, after a newer bank file is brought in. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const matched = await matchRunToBank(tx, id)
    if (matched) await audit(event, { action: 'payroll.matched', entity: 'payroll_run', entityId: id, after: { bankLinesMatched: matched } }, tx)
    return { matched }
  })
})
