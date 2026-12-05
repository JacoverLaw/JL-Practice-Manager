import { ReportRange, csvMoney } from '#shared/accounting'

/** Accounts receivable aging as of a day. Not in the cash-basis books; worked out from the invoices. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'reports')
  const { to, format } = await getValidatedQuery(event, ReportRange.parse)
  const report = await receivablesAging(useDb(), to ?? firmToday())
  if (format !== 'csv') return report
  const buckets = AGING_BUCKETS.map(b => b.key)
  return sendCsv(event, `Receivables-${report.asOf}`, [
    ['Accounts receivable aging', `As of ${report.asOf}`],
    [],
    ['Client', 'Invoice', 'Date', 'Due', 'Days late', ...AGING_BUCKETS.map(b => b.label), 'Total', 'Matter'],
    ...report.groups.flatMap(g => g.items.map(r => [g.name, r.number ?? '', r.date, r.dueOn, Math.max(r.daysLate, 0), ...buckets.map(k => r.bucket === k ? csvMoney(r.owedCents) : ''), csvMoney(r.owedCents), r.matter ?? ''])),
    [],
    ['Total', '', '', '', '', ...buckets.map(k => csvMoney(report.buckets[k])), csvMoney(report.owedCents)]
  ])
})
