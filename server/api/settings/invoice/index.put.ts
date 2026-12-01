import { z } from 'zod'
import { InvoiceSettings } from '#shared/invoiceSettings'

const Body = z.object({
  settings: InvoiceSettings,
  /** Only sent when the owner changes where numbering continues from. */
  nextNumber: z.number().int().min(1).max(999_999_999).optional()
})

export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, Body.parse)
  const db = useDb()
  return await db.transaction(async (tx) => {
    const before = { settings: await getSetting(tx, 'invoice'), nextNumber: await peekNextInvoiceNumber(tx) }
    await putSetting(tx, 'invoice', body.settings)
    if (body.nextNumber !== undefined && body.nextNumber !== before.nextNumber) await setNextInvoiceNumber(tx, body.nextNumber)
    const after = { settings: body.settings, nextNumber: await peekNextInvoiceNumber(tx) }
    await audit(event, { action: 'settings.invoice_saved', entity: 'settings', entityId: 'invoice', before, after }, tx)
    return after
  })
})
