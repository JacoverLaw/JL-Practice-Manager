import { ReportRange, csvMoney } from '#shared/accounting'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'reports')
  const { to, format } = await getValidatedQuery(event, ReportRange.parse)
  const report = await balanceSheet(useDb(), to ?? firmToday())
  if (format !== 'csv') return report
  const rows = (list: typeof report.assets) => list.map(a => [`${a.code} ${a.name}`, csvMoney(a.balanceCents)])
  return sendCsv(event, `Balance-sheet-${report.asOf}`, [
    ['Balance sheet (cash basis)', `As of ${report.asOf}`],
    [],
    ['Assets'], ...rows(report.assets), ['Total assets', csvMoney(report.assetCents)],
    [],
    ['Liabilities'], ...rows(report.liabilities), ['Total liabilities', csvMoney(report.liabilityCents)],
    [],
    ['Equity'], ...rows(report.equity),
    ['Earnings from earlier years', csvMoney(report.priorEarningsCents)],
    ['Net income this year', csvMoney(report.currentEarningsCents)],
    ['Total equity', csvMoney(report.equityCents)],
    [],
    ['Total liabilities and equity', csvMoney(report.liabilityCents + report.equityCents)]
  ])
})
