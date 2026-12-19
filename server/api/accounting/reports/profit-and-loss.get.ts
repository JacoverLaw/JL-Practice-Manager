import { z } from 'zod'
import { ReportRange, csvMoney } from '#shared/accounting'

const Query = ReportRange.extend({ compare: z.enum(['prior_year']).optional() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'reports')
  const { from, to, format, compare } = await getValidatedQuery(event, Query.parse)
  const range = { from, to: to ?? firmToday() }
  if (compare === 'prior_year') {
    const report = await profitAndLossCompared(useDb(), range)
    if (format !== 'csv') return { ...report, compare }
    const p = report.prior
    const line = (a: { code: string, name: string, balanceCents: number, priorCents: number }) => [a.code ? `${a.code} ${a.name}` : `${a.name} (from Clio)`, csvMoney(a.balanceCents), csvMoney(a.priorCents), csvMoney(a.balanceCents - a.priorCents)]
    return sendCsv(event, `Profit-and-loss-${report.from ?? 'start'}-to-${report.to}-compared`, [
      ['Profit and loss (cash basis)', `${report.from ?? 'Start'} to ${report.to}`, `${p.from ?? 'Start'} to ${p.to}`, 'Change'],
      [],
      ['Income'],
      ...report.income.map(line),
      ['Total income', csvMoney(report.incomeCents), csvMoney(p.incomeCents), csvMoney(report.incomeCents - p.incomeCents)],
      [],
      ['Expenses'],
      ...report.expenses.map(line),
      ['Total expenses', csvMoney(report.expenseCents), csvMoney(p.expenseCents), csvMoney(report.expenseCents - p.expenseCents)],
      [],
      ['Net income', csvMoney(report.netCents), csvMoney(p.netCents), csvMoney(report.netCents - p.netCents)],
      ...(p.usesHistory ? [[], ['Earlier figures include Clio Accounting history, by whole month.']] : [])
    ])
  }
  const report = await profitAndLoss(useDb(), range)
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
