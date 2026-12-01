import type { PdfFonts } from './invoicePdf'

const cache = new Map<string, PdfFonts>()

/** The two weights of the chosen typeface, bundled with the server so nothing is fetched. */
export async function loadPdfFonts(font: 'sans' | 'serif'): Promise<PdfFonts> {
  const hit = cache.get(font)
  if (hit) return hit
  const assets = useStorage('assets:server')
  const [regular, bold] = await Promise.all([
    assets.getItemRaw(`fonts/${font}-400.woff`),
    assets.getItemRaw(`fonts/${font}-600.woff`)
  ])
  if (!regular || !bold) throw createError({ statusCode: 500, statusMessage: 'The invoice fonts are missing from this build' })
  const fonts = { regular: Buffer.from(regular as Uint8Array), bold: Buffer.from(bold as Uint8Array) }
  cache.set(font, fonts)
  return fonts
}

/** The finished PDF for a stored invoice, using the current invoice settings. */
export async function invoicePdf(id: string) {
  const db = useDb()
  const [data, settings, logo] = await Promise.all([loadInvoice(db, id), loadInvoiceSettings(db), loadLogo(db)])
  const pdf = await renderInvoicePdf(toPdfInvoice(data), settings, await loadPdfFonts(settings.layout.font), logo)
  return { pdf, filename: invoiceFileName(data.invoice, settings.firm.name), data, settings }
}
