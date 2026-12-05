import { and, desc, eq, gte, ilike, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { contacts, expenses, matters } from '../../db/schema'
import { ListRange } from '#shared/time'
import type { ExpenseFileMeta } from '#shared/expenseFiles'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const q = await getValidatedQuery(event, ListRange.parse)
  const like = q.q ? `%${q.q.replace(/[\\%_]/g, m => `\\${m}`)}%` : null
  const vendor = alias(contacts, 'vendor')

  const rows = await useDb().select({
    id: expenses.id,
    matterId: expenses.matterId,
    matterNumber: matters.number,
    matterTitle: matters.title,
    clientId: matters.clientId,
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
    vendorName: vendor.displayName,
    /** Where its bill to pay stands, when it was also entered as one. */
    billStatus: sql<'open' | 'waiting' | 'paid' | null>`(select case when b.status = 'open' and b.marked_paid_on is not null then 'waiting' else b.status end from bill_lines bl join bills b on b.id = bl.bill_id where bl.expense_id = ${expenses.id} limit 1)`,
    /** The vendor record it is paid through, when there is one: editing opens that. */
    billId: sql<string | null>`(select bl.bill_id from bill_lines bl where bl.expense_id = ${expenses.id} limit 1)`,
    billDueOn: sql<string | null>`(select b.due_on::text from bill_lines bl join bills b on b.id = bl.bill_id where bl.expense_id = ${expenses.id} limit 1)`,
    /** What decides whether it can still be made a bill to pay (see expenseBillBlock). */
    fromClio: sql<boolean>`${expenses.clioId} is not null`,
    fromBank: sql<boolean>`exists (select 1 from bank_transactions bt where bt.expense_id = ${expenses.id})`,
    fromBillPayment: sql<boolean>`${expenses.billPaymentId} is not null`,
    /** Receipts and invoices kept with it. */
    files: sql<ExpenseFileMeta[]>`coalesce((select json_agg(json_build_object('id', f.id, 'fileName', f.file_name, 'contentType', f.content_type, 'sizeBytes', f.size_bytes) order by f.created_at) from expense_files f where f.expense_id = ${expenses.id} or f.bill_id = (select bl.bill_id from bill_lines bl where bl.expense_id = ${expenses.id} limit 1)), '[]'::json)`
  }).from(expenses)
    .innerJoin(matters, eq(matters.id, expenses.matterId))
    .innerJoin(contacts, eq(contacts.id, matters.clientId))
    .leftJoin(vendor, eq(vendor.id, expenses.vendorId))
    .where(and(
      q.matterId ? eq(expenses.matterId, q.matterId) : undefined,
      q.clientId ? eq(matters.clientId, q.clientId) : undefined,
      like ? or(ilike(expenses.description, like), ilike(expenses.category, like), ilike(vendor.displayName, like), ilike(matters.title, like), ilike(contacts.displayName, like)) : undefined,
      q.state === 'unbilled' ? and(eq(expenses.billable, true), eq(expenses.billedInClio, false), isNull(expenses.invoiceId)) : undefined,
      q.state === 'invoiced' ? isNotNull(expenses.invoiceId) : undefined,
      q.state === 'clio' ? eq(expenses.billedInClio, true) : undefined,
      q.state === 'nonbillable' ? eq(expenses.billable, false) : undefined,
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
