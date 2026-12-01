import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** The reconciliation as a report to print or file. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'trust')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const [view, settings] = await Promise.all([loadReconciliation(db, id), loadInvoiceSettings(db)])
  const pdf = await renderReportPdf(reconciliationReport(view, settings.firm.name), await loadPdfFonts(settings.layout.font))
  setResponseHeaders(event, {
    'content-type': 'application/pdf',
    'content-disposition': `inline; filename="Trust-reconciliation-${view.reconciliation.statementDate}.pdf"`,
    'cache-control': 'no-store'
  })
  return pdf
})
