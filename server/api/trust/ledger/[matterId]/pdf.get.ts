import { z } from 'zod'

const Params = z.object({ matterId: z.string().uuid() })

/** One matter's trust ledger as a report to print or send to the client. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'trust')
  const { matterId } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const settings = await loadInvoiceSettings(db)
  const { fileName, ...report } = await matterLedgerReport(db, matterId, settings.firm.name)
  const pdf = await renderReportPdf(report, await loadPdfFonts(settings.layout.font))
  setResponseHeaders(event, {
    'content-type': 'application/pdf',
    'content-disposition': `inline; filename="${fileName}"`,
    'cache-control': 'no-store'
  })
  return pdf
})
