import { InvoiceSettings } from '#shared/invoiceSettings'

/** A sample invoice drawn with the settings on screen, before they are saved. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const settings = await readValidatedBody(event, InvoiceSettings.parse)
  const pdf = await renderInvoicePdf(SAMPLE_INVOICE, settings, await loadPdfFonts(settings.layout.font), await loadLogo(useDb()))
  setResponseHeaders(event, { 'content-type': 'application/pdf', 'cache-control': 'no-store' })
  return pdf
})
