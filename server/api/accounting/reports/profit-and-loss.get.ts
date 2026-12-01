import { ReportRange, csvMoney } from '#shared/accounting'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'reports')
  const { from, to, format } = await getValidatedQuery(event, ReportRange.parse)
  const report = await profitAndLoss(useDb(), { from, to: to ?? firmToday() })
  if (format !== 'csv') return report
  return sendCsv(event, `Profit-and-loss-${report.from ?? 'start'}-to-${report.to}`, [
    ['Profit and loss (cash basis)', `${report.from ?? 'Start'} to ${report.to}`],
    [],
    ['Income'],
    ...report.income.map(a => [`${a.code} ${a.name}`, csvMoney(a.balanceCents)]),
    ['Total income', csvMoney(report.incomeCents)],
    [],
    ['Expenses'],
    ...report.expenses.map(a => [`${a.code} ${a.name}`, csvMoney(a.balanceCents)]),
    ['Total expenses', csvMoney(report.expenseCents)],
    [],
    ['Net income', csvMoney(report.netCents)]
  ])
})
