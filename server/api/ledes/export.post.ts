import { LedesExport } from '#shared/ledes'

/** Makes the LEDES file for the chosen invoices, all for one client. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { invoiceIds } = await readValidatedBody(event, LedesExport.parse)
  const file = await exportLedes(useDb(), invoiceIds)
  for (const id of invoiceIds) await audit(event, { action: 'invoice.ledes_exported', entity: 'invoice', entityId: id, after: { format: file.format, filename: file.filename } })
  return file
})
