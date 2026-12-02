import { z } from 'zod'
import { PayrollVoidInput } from '#shared/payroll'

const Params = z.object({ id: z.string().uuid() })

/** Voids a payroll run: its entry is reversed and its bank lines go back to the review list. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { reason } = await readValidatedBody(event, PayrollVoidInput.parse)
  return await useDb().transaction(async (tx) => {
    const { before, run, released } = await voidPayrollRun(tx, id, reason, user.id)
    await audit(event, { action: 'payroll.voided', entity: 'payroll_run', entityId: id, before, after: { status: run.status, reason, bankLinesReleased: released } }, tx)
    return { id, released }
  })
})
