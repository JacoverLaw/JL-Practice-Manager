import { and, desc, eq, gte, ilike, isNotNull, isNull, lte, or } from 'drizzle-orm'
import { contacts, matters, timeEntries } from '../../db/schema'
import { ListRange, timeValueCents } from '#shared/time'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const q = await getValidatedQuery(event, ListRange.parse)
  const like = q.q ? `%${q.q.replace(/[\\%_]/g, m => `\\${m}`)}%` : null

  const rows = await useDb().select({
    id: timeEntries.id,
    matterId: timeEntries.matterId,
    matterNumber: matters.number,
    matterTitle: matters.title,
    clientId: matters.clientId,
    clientName: contacts.displayName,
    workedOn: timeEntries.workedOn,
    minutes: timeEntries.minutes,
    description: timeEntries.description,
    billable: timeEntries.billable,
    billedInClio: timeEntries.billedInClio,
    invoiceId: timeEntries.invoiceId,
    rateCents: timeEntries.rateCents
  }).from(timeEntries)
    .innerJoin(matters, eq(matters.id, timeEntries.matterId))
    .innerJoin(contacts, eq(contacts.id, matters.clientId))
    .where(and(
      q.matterId ? eq(timeEntries.matterId, q.matterId) : undefined,
      q.clientId ? eq(matters.clientId, q.clientId) : undefined,
      like ? or(ilike(timeEntries.description, like), ilike(matters.title, like), ilike(contacts.displayName, like)) : undefined,
      q.state === 'unbilled' ? and(eq(timeEntries.billable, true), eq(timeEntries.billedInClio, false), isNull(timeEntries.invoiceId)) : undefined,
      q.state === 'invoiced' ? isNotNull(timeEntries.invoiceId) : undefined,
      q.state === 'clio' ? eq(timeEntries.billedInClio, true) : undefined,
      q.state === 'nonbillable' ? eq(timeEntries.billable, false) : undefined,
      q.from ? gte(timeEntries.workedOn, q.from) : undefined,
      q.to ? lte(timeEntries.workedOn, q.to) : undefined
    ))
    .orderBy(desc(timeEntries.workedOn), desc(timeEntries.createdAt))
    .limit(q.limit)

  const billable = rows.filter(r => r.billable)
  return {
    rows: rows.map(r => ({ ...r, valueCents: r.billable ? timeValueCents(r.minutes, r.rateCents) : 0 })),
    totals: {
      minutes: rows.reduce((n, r) => n + r.minutes, 0),
      billableMinutes: billable.reduce((n, r) => n + r.minutes, 0),
      valueCents: billable.reduce((n, r) => n + timeValueCents(r.minutes, r.rateCents), 0)
    }
  }
})
