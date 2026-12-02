import { PayrollRunInput } from '#shared/payroll'

/** Enters a payroll run in the books and matches its withdrawals to bank lines already brought in. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const input = await readValidatedBody(event, PayrollRunInput.parse)
  return await useDb().transaction(async (tx) => {
    const { run, matched } = await postPayrollRun(tx, input, user.id)
    await audit(event, { action: 'payroll.posted', entity: 'payroll_run', entityId: run.id, after: { ...run, employees: input.employees, bankLinesMatched: matched } }, tx)
    return { id: run.id, matched }
  })
})
