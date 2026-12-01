import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })
const Query = z.object({
  kind: z.enum(['invoice', 'reminder', 'receipt']),
  templateId: z.string().uuid().optional(),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
})

/** The email as it would go out for this invoice, ready to look over and change. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const q = await getValidatedQuery(event, Query.parse)
  const db = useDb()
  const [settings, email] = await Promise.all([loadInvoiceSettings(db), loadEmailSettings(db)])
  const draft = await draftEmail(db, id, q.kind, q.templateId, settings, q.today)
  return {
    ready: emailReady(email),
    from: email.fromAddress,
    templateId: draft.template?.id ?? null,
    to: draft.to.join(', '),
    subject: draft.subject,
    body: draft.body,
    blocker: draft.blocker,
    attachment: invoiceFileName(draft.data.invoice, settings.firm.name)
  }
})
