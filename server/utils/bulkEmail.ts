import type { EmailKind } from '#shared/invoiceSettings'

export interface BulkRow {
  invoiceId: string
  number: string | null
  clientName: string
  matterTitle: string
  to: string
  cc: string
  subject: string
  body: string
  /** Why this one will not be sent, when it will not. */
  problem: string | null
}

/** Works out the message for each chosen invoice, without sending anything. */
export async function planBulkEmail(ids: string[], kind: EmailKind, templateId: string, today: string, userId: string | null = null) {
  const db = useDb()
  const settings = await loadInvoiceSettings(db)
  const rows: BulkRow[] = []
  for (const id of ids) {
    if (kind !== 'receipt') await linkForEmail(db, id, userId)
    const d = await draftEmail(db, id, kind, templateId, settings, today)
    rows.push({
      invoiceId: id,
      number: d.data.invoice.number,
      clientName: d.data.clientName,
      matterTitle: d.data.matterTitle,
      to: d.to.join(', '),
      cc: d.cc.join(', '),
      subject: d.subject,
      body: d.body,
      problem: d.blocker ?? (d.to.length ? null : 'No email address for this client.')
    })
  }
  return rows
}
