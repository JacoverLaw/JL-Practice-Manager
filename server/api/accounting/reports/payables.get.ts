import { ReportRange, csvMoney } from '#shared/accounting'

/** Accounts payable aging (unpaid bills) as of a day. Not in the cash-basis books; worked out from the bills. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'reports')
  const { to, format } = await getValidatedQuery(event, ReportRange.parse)
  const report = await payablesAging(useDb(), to ?? firmToday())
  if (format !== 'csv') return report
  const buckets = AGING_BUCKETS.map(b => b.key)
  return sendCsv(event, `Payables-${report.asOf}`, [
    ['Accounts payable aging (unpaid bills)', `As of ${report.asOf}`],
    [],
    ['Vendor', 'Vendor invoice no.', 'Date', 'Due', 'Days late', ...AGING_BUCKETS.map(b => b.label), 'Total', 'Note'],
    ...report.groups.flatMap(g => g.items.map(r => [g.name, r.number ?? '', r.date, r.dueOn, Math.max(r.daysLate, 0), ...buckets.map(k => r.bucket === k ? csvMoney(r.owedCents) : ''), csvMoney(r.owedCents), r.markedPaidOn ? `Marked paid ${r.markedPaidOn}, waiting for its bank line` : ''])),
    [],
    ['Total', '', '', '', '', ...buckets.map(k => csvMoney(report.buckets[k])), csvMoney(report.owedCents)]
  ])
})
