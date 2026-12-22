/** Invoice settings, whether a logo is stored, and the number the next invoice will get. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const db = useDb()
  const [settings, logo, nextNumber, timekeepers] = await Promise.all([loadInvoiceSettings(db), getSetting(db, 'invoice_logo'), peekNextInvoiceNumber(db), loadTimekeepers(db)])
  return { settings, hasLogo: !!logo, nextNumber, timekeepers }
})
