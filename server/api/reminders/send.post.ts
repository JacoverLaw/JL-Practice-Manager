import { CombinedReminderInput } from '#shared/invoiceSettings'

let running = false

/** Sends each client one reminder covering all of their chosen unpaid invoices, each attached. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const body = await readValidatedBody(event, CombinedReminderInput.parse)
  if (running) throw createError({ statusCode: 409, statusMessage: 'A send is already running. Wait for it to finish.' })
  running = true
  try {
    const db = useDb()
    const send = await mailSender(db)
    const { template, plans } = await planCombinedReminders(body.invoiceIds, body.templateId, body.today)
    const results: { key: string, clientId: string, clientName: string, to: string, invoices: number, status: 'sent' | 'failed' | 'skipped', detail: string | null }[] = []
    for (const p of plans) {
      const base = { key: p.key, clientId: p.clientId, clientName: p.clientName, to: p.to, invoices: p.invoices.length }
      if (p.problem) {
        results.push({ ...base, status: 'skipped', detail: p.problem })
        continue
      }
      const files: { filename: string, content: Buffer }[] = []
      for (const inv of p.invoices) {
        const { pdf, filename } = await invoicePdf(inv.id)
        files.push({ filename, content: pdf })
      }
      const [firstInvoice, ...rest] = p.invoices
      const row = await sendAndLog(db, send, {
        invoiceId: firstInvoice!.id, moreInvoiceIds: rest.map(i => i.id), kind: 'reminder', templateName: template.name,
        to: validAddresses(p.to), cc: validAddresses(p.cc), subject: p.subject, body: p.body,
        attachment: files[0] ?? null, moreAttachments: files.slice(1), userId: user.id
      })
      results.push({ ...base, status: row.status === 'sent' ? 'sent' : 'failed', detail: row.error })
    }
    const count = (s: string) => results.filter(r => r.status === s).length
    await audit(event, {
      action: 'invoice.reminded_combined', entity: 'invoice',
      after: { template: template.name, sent: count('sent'), failed: count('failed'), skipped: count('skipped'), clients: results.map(r => ({ id: r.clientId, invoices: r.invoices, status: r.status })) }
    })
    return { results, sent: count('sent'), failed: count('failed'), skipped: count('skipped') }
  }
  finally {
    running = false
  }
})
