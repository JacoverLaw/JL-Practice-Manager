import { z } from 'zod'
import { and, desc, eq, sql } from 'drizzle-orm'
import { contacts, invoices, matters } from '../../db/schema'

const Query = z.object({
  matterId: z.string().uuid().optional(),
  /** open = issued and not fully paid. */
  status: z.enum(['draft', 'open', 'paid', 'void', 'all']).default('all')
})

export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const q = await getValidatedQuery(event, Query.parse)
  const rows = await useDb().select({
    id: invoices.id,
    number: invoices.number,
    status: invoices.status,
    issuedOn: invoices.issuedOn,
    dueOn: invoices.dueOn,
    totalCents: invoices.totalCents,
    paidCents: invoices.paidCents,
    matterId: invoices.matterId,
    matterNumber: matters.number,
    matterTitle: matters.title,
    clientName: contacts.displayName,
    createdAt: invoices.createdAt,
    clientEmail: contacts.email,
    /** When the invoice itself was last emailed; null when it never was. */
    sentAt: sql<string | null>`(select max(e.at) from email_log e where e.invoice_id = ${invoices.id} and e.status = 'sent' and e.kind = 'invoice')`,
    remindedAt: sql<string | null>`(select max(e.at) from email_log e where e.invoice_id = ${invoices.id} and e.status = 'sent' and e.kind = 'reminder')`,
    reminders: sql<number>`(select count(*)::int from email_log e where e.invoice_id = ${invoices.id} and e.status = 'sent' and e.kind = 'reminder')`
  }).from(invoices)
    .innerJoin(matters, eq(matters.id, invoices.matterId))
    .innerJoin(contacts, eq(contacts.id, invoices.clientId))
    .where(and(
      q.matterId ? eq(invoices.matterId, q.matterId) : undefined,
      q.status === 'all' ? undefined : q.status === 'open' ? eq(invoices.status, 'issued') : eq(invoices.status, q.status)
    ))
    .orderBy(sql`${invoices.status} = 'draft' desc`, desc(invoices.issuedOn), desc(invoices.createdAt))
    .limit(1000)

  const open = rows.filter(r => r.status === 'issued')
  return {
    rows,
    totals: {
      outstandingCents: open.reduce((n, r) => n + r.totalCents - r.paidCents, 0),
      draftCents: rows.filter(r => r.status === 'draft').reduce((n, r) => n + r.totalCents, 0)
    }
  }
})
