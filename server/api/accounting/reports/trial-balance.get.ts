import { ReportRange, csvMoney } from '#shared/accounting'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'reports')
  const { to, format } = await getValidatedQuery(event, ReportRange.parse)
  const report = await trialBalance(useDb(), to ?? firmToday())
  if (format !== 'csv') return report
  return sendCsv(event, `Trial-balance-${report.asOf}`, [
    ['Trial balance', `As of ${report.asOf}`],
    ['Account', 'Name', 'Debit', 'Credit'],
    ...report.rows.map(r => [r.code, r.name, r.debitCents ? csvMoney(r.debitCents) : '', r.creditCents ? csvMoney(r.creditCents) : '']),
    ['', 'Total', csvMoney(report.debitCents), csvMoney(report.creditCents)]
  ])
})
