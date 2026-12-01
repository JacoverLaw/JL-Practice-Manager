import { ReportRange, csvMoney } from '#shared/accounting'

/** Every entry in the period with its lines: the general journal, for the accountant. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'reports')
  const { from, to, format } = await getValidatedQuery(event, ReportRange.parse)
  const entries = await listEntries(useDb(), { from, to, limit: 50000 })
  if (format !== 'csv') return { entries }
  return sendCsv(event, `Journal-${from ?? 'start'}-to-${to ?? firmToday()}`, [
    ['Date', 'Entry', 'Description', 'Source', 'Account', 'Name', 'Debit', 'Credit'],
    ...entries.reverse().flatMap(e => e.lines.map(l => [e.date, e.id.slice(0, 8), e.memo, e.source, l.code, l.account, l.debitCents ? csvMoney(l.debitCents) : '', l.creditCents ? csvMoney(l.creditCents) : '']))
  ])
})
