import { and, desc, eq, gte, lte } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { contacts, expenses, matters } from '../../db/schema'
import { ListRange } from '#shared/time'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const q = await getValidatedQuery(event, ListRange.parse)
  const vendor = alias(contacts, 'vendor')

  const rows = await useDb().select({
    id: expenses.id,
    matterId: expenses.matterId,
    matterNumber: matters.number,
    matterTitle: matters.title,
    clientName: contacts.displayName,
    incurredOn: expenses.incurredOn,
    amountCents: expenses.amountCents,
    description: expenses.description,
    category: expenses.category,
    kind: expenses.kind,
    billable: expenses.billable,
    billedInClio: expenses.billedInClio,
    invoiceId: expenses.invoiceId,
    vendorId: expenses.vendorId,
    vendorName: vendor.displayName
  }).from(expenses)
    .innerJoin(matters, eq(matters.id, expenses.matterId))
    .innerJoin(contacts, eq(contacts.id, matters.clientId))
    .leftJoin(vendor, eq(vendor.id, expenses.vendorId))
    .where(and(
      q.matterId ? eq(expenses.matterId, q.matterId) : undefined,
      q.from ? gte(expenses.incurredOn, q.from) : undefined,
      q.to ? lte(expenses.incurredOn, q.to) : undefined
    ))
    .orderBy(desc(expenses.incurredOn), desc(expenses.createdAt))
    .limit(q.limit)

  return {
    rows,
    totals: {
      amountCents: rows.reduce((n, r) => n + r.amountCents, 0),
      billableCents: rows.filter(r => r.billable).reduce((n, r) => n + r.amountCents, 0)
    }
  }
})
