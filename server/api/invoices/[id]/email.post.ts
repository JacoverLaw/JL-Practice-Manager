import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { SendEmailInput, parseAddresses } from '#shared/invoiceSettings'
import { emailTemplates } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Emails one invoice, reminder or receipt, with the wording as edited on screen. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, SendEmailInput.parse)
  const to = parseAddresses(body.to)
  const cc = parseAddresses(body.cc)
  if (!to?.length) throw createError({ statusCode: 400, statusMessage: 'Check the "To" addresses. Separate several with commas.' })
  if (!cc) throw createError({ statusCode: 400, statusMessage: 'Check the "Cc" addresses. Separate several with commas.' })

  const db = useDb()
  const send = await mailSender(db)
  const { pdf, filename, data } = await invoicePdf(id)
  const blocker = emailBlocker(data, body.kind)
  if (blocker) throw createError({ statusCode: 409, statusMessage: blocker })
  const [template] = body.templateId ? await db.select().from(emailTemplates).where(eq(emailTemplates.id, body.templateId)).limit(1) : []

  const row = await sendAndLog(db, send, {
    invoiceId: id, kind: body.kind, templateName: template?.name ?? null, to, cc,
    subject: body.subject, body: body.body,
    attachment: body.attachPdf ? { filename, content: pdf } : null,
    userId: user.id
  })
  await audit(event, { action: row.status === 'sent' ? 'invoice.emailed' : 'invoice.email_failed', entity: 'invoice', entityId: id, after: { kind: body.kind, to: row.toAddresses, subject: row.subject, error: row.error } })
  if (row.status !== 'sent') throw createError({ statusCode: 502, statusMessage: row.error ?? 'The message could not be sent.' })
  return row
})
