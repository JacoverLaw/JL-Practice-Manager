import { eq } from 'drizzle-orm'
import { BulkEmailInput, parseAddresses } from '#shared/invoiceSettings'
import { emailTemplates } from '../../db/schema'

let running = false

/** Sends the chosen template for each chosen invoice, one after another. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const body = await readValidatedBody(event, BulkEmailInput.parse)
  if (running) throw createError({ statusCode: 409, statusMessage: 'A bulk send is already running. Wait for it to finish.' })
  running = true
  try {
    const db = useDb()
    const send = await mailSender(db)
    const [template] = await db.select().from(emailTemplates).where(eq(emailTemplates.id, body.templateId)).limit(1)
    if (!template || template.kind !== body.kind) throw createError({ statusCode: 400, statusMessage: 'Choose a template for this kind of email.' })
    const plan = await planBulkEmail(body.invoiceIds, body.kind, body.templateId, body.today, user.id)
    const results: { invoiceId: string, number: string | null, clientName: string, to: string, status: 'sent' | 'failed' | 'skipped', detail: string | null }[] = []
    for (const p of plan) {
      const base = { invoiceId: p.invoiceId, number: p.number, clientName: p.clientName, to: p.to }
      if (p.problem) {
        results.push({ ...base, status: 'skipped', detail: p.problem })
        continue
      }
      const { pdf, filename } = await invoicePdf(p.invoiceId)
      const row = await sendAndLog(db, send, {
        invoiceId: p.invoiceId, kind: body.kind, templateName: template.name, to: parseAddresses(p.to) ?? [], cc: parseAddresses(p.cc) ?? [],
        subject: p.subject, body: p.body, attachment: { filename, content: pdf }, userId: user.id
      })
      results.push({ ...base, status: row.status === 'sent' ? 'sent' : 'failed', detail: row.error })
    }
    const count = (s: string) => results.filter(r => r.status === s).length
    await audit(event, {
      action: 'invoice.emailed_bulk', entity: 'invoice',
      after: { kind: body.kind, template: template.name, sent: count('sent'), failed: count('failed'), skipped: count('skipped'), invoices: results.map(r => ({ id: r.invoiceId, number: r.number, status: r.status })) }
    })
    return { results, sent: count('sent'), failed: count('failed'), skipped: count('skipped') }
  }
  finally {
    running = false
  }
})
