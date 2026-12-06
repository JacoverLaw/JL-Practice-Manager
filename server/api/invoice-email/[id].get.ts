import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })
const Query = z.object({
  kind: z.enum(['invoice', 'reminder', 'receipt']),
  templateId: z.string().uuid().optional(),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
})

/** The email as it would go out for this invoice, ready to look over and change. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const q = await getValidatedQuery(event, Query.parse)
  const db = useDb()
  const [settings, email] = await Promise.all([loadInvoiceSettings(db), loadEmailSettings(db)])
  // An invoice or reminder carries a link to pay online when Confido is set up for it.
  const payLinkNote = q.kind === 'receipt' ? null : await linkForEmail(db, id, user.id)
  const draft = await draftEmail(db, id, q.kind, q.templateId, settings, q.today)
  return {
    ready: emailReady(email),
    from: email.fromAddress,
    templateId: draft.template?.id ?? null,
    to: draft.to.join(', '),
    cc: draft.cc.join(', '),
    recipientSource: draft.recipientSource,
    clientId: draft.data.invoice.clientId,
    matterId: draft.data.invoice.matterId,
    subject: draft.subject,
    body: draft.body,
    blocker: draft.blocker,
    payLinkNote,
    attachment: invoiceFileName(draft.data.invoice, settings.firm.name)
  }
})
