import { and, asc, desc, eq, inArray, isNull, lte, ne, sql } from 'drizzle-orm'
import { contacts, emailLog, expenses, invoiceCounters, invoiceCredits, invoiceLines, invoices, matters, paymentLinks, payments, timeEntries } from '../db/schema'
import { addDays, invoiceTotals } from '#shared/billing'
import { loadInvoiceSettings } from './settings'
import { timeValueCents } from '#shared/time'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const fail = (statusCode: number, statusMessage: string) => {
  // Outside the server (tests) there is no createError; a plain Error carries the same message.
  const make = (globalThis as any).createError as undefined | ((o: object) => Error)
  return make ? make({ statusCode, statusMessage }) : Object.assign(new Error(statusMessage), { statusCode, statusMessage })
}

/** First invoice number when none has been issued yet. */
const FIRST_INVOICE_NUMBER = 1001

/** The next invoice number. Call inside the transaction that issues the invoice. */
export async function nextInvoiceNumber(tx: Tx): Promise<string> {
  const [row] = await tx.insert(invoiceCounters).values({ key: 'invoice', last: FIRST_INVOICE_NUMBER })
    .onConflictDoUpdate({ target: invoiceCounters.key, set: { last: sql`${invoiceCounters.last} + 1` } })
    .returning()
  return String(row!.last)
}

/** The number the next issued invoice will get. */
export async function peekNextInvoiceNumber(db: Db | Tx): Promise<number> {
  const [row] = await db.select().from(invoiceCounters).where(eq(invoiceCounters.key, 'invoice')).limit(1)
  return row ? row.last + 1 : FIRST_INVOICE_NUMBER
}

/** Sets where numbering continues from. Refuses a number at or below one already used. */
export async function setNextInvoiceNumber(tx: Tx, next: number) {
  const [used] = await tx.select({ max: sql<number | null>`max(${invoices.number}::bigint) filter (where ${invoices.number} ~ '^[0-9]+$')` }).from(invoices)
  if (used?.max != null && next <= Number(used.max)) throw fail(409, `Invoice ${used.max} already exists, so the next number must be higher than that.`)
  await tx.insert(invoiceCounters).values({ key: 'invoice', last: next - 1 })
    .onConflictDoUpdate({ target: invoiceCounters.key, set: { last: next - 1 } })
}

/**
 * Work that can go on an invoice: billable, not already on one, and not
 * already billed in Clio. Time on a flat-fee matter is never billed by the hour.
 */
const unbilledTime = (matterId: string, through?: string) => and(
  eq(timeEntries.matterId, matterId),
  eq(timeEntries.billable, true),
  eq(timeEntries.billedInClio, false),
  isNull(timeEntries.invoiceId),
  through ? lte(timeEntries.workedOn, through) : undefined
)
const unbilledExpenses = (matterId: string, through?: string) => and(
  eq(expenses.matterId, matterId),
  eq(expenses.billable, true),
  eq(expenses.billedInClio, false),
  isNull(expenses.invoiceId),
  through ? lte(expenses.incurredOn, through) : undefined
)

/** A flat fee is suggested once per matter, and never for matters that were billed in Clio. */
async function flatFeeDue(db: Db | Tx, matter: { id: string, billingMode: string, flatFeeCents: number | null, clioId: number | null }) {
  if (matter.billingMode === 'hourly' || !matter.flatFeeCents || matter.clioId != null) return 0
  const [already] = await db.select({ id: invoiceLines.id }).from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(eq(invoices.matterId, matter.id), ne(invoices.status, 'void'), eq(invoiceLines.kind, 'flat_fee')))
    .limit(1)
  return already ? 0 : matter.flatFeeCents
}

export interface UnbilledMatter {
  matterId: string
  number: string
  title: string
  clientName: string
  minutes: number
  timeCents: number
  expenseCents: number
  flatFeeCents: number
  totalCents: number
  oldest: string | null
  draftId: string | null
}

/** Every matter with something ready to bill, largest first. */
export async function unbilledByMatter(db: Db | Tx): Promise<UnbilledMatter[]> {
  const rows = await db.execute<{
    id: string, number: string, title: string, client: string, billing_mode: string, flat_fee_cents: number | null, clio_id: number | null
    minutes: number, time_cents: number, expense_cents: number, oldest: string | null, flat_billed: boolean, draft_id: string | null
  }>(sql`
    select m.id, m.number, m.title, c.display_name as client, m.billing_mode, m.flat_fee_cents, m.clio_id,
      coalesce(t.minutes, 0)::int as minutes, coalesce(t.cents, 0)::int as time_cents,
      coalesce(e.cents, 0)::int as expense_cents,
      least(t.oldest, e.oldest)::text as oldest,
      exists (select 1 from invoice_lines l join invoices i on i.id = l.invoice_id
              where i.matter_id = m.id and i.status <> 'void' and l.kind = 'flat_fee') as flat_billed,
      (select i.id from invoices i where i.matter_id = m.id and i.status = 'draft' order by i.created_at desc limit 1) as draft_id
    from matters m
    join contacts c on c.id = m.client_id
    left join lateral (
      select sum(te.minutes) as minutes, sum(round(te.minutes * coalesce(te.rate_cents, 0) / 60.0)) as cents, min(te.worked_on) as oldest
      from time_entries te
      where te.matter_id = m.id and te.billable and not te.billed_in_clio and te.invoice_id is null and m.billing_mode <> 'flat_fee'
    ) t on true
    left join lateral (
      select sum(ex.amount_cents) as cents, min(ex.incurred_on) as oldest
      from expenses ex
      where ex.matter_id = m.id and ex.billable and not ex.billed_in_clio and ex.invoice_id is null
    ) e on true
  `)
  return rows.map((r) => {
    const flatFeeCents = r.billing_mode !== 'hourly' && r.flat_fee_cents && r.clio_id == null && !r.flat_billed ? r.flat_fee_cents : 0
    return {
      matterId: r.id, number: r.number, title: r.title, clientName: r.client,
      minutes: r.minutes, timeCents: r.time_cents, expenseCents: r.expense_cents, flatFeeCents,
      totalCents: r.time_cents + r.expense_cents + flatFeeCents,
      oldest: r.oldest, draftId: r.draft_id
    }
  }).filter(r => r.minutes > 0 || r.expenseCents > 0 || r.flatFeeCents > 0)
    .sort((a, b) => b.totalCents - a.totalCents)
}

/** Brings the stored totals, and paid/issued status, in line with the lines and payments. */
export async function recalcInvoice(tx: Tx, invoiceId: string) {
  const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for('update').limit(1)
  if (!inv) throw fail(404, 'Invoice not found')
  const lines = await tx.select({ amountCents: invoiceLines.amountCents }).from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId))
  const [paid] = await tx.select({ cents: sql<number>`coalesce(sum(${payments.amountCents}), 0)::int` }).from(payments).where(eq(payments.invoiceId, invoiceId))
  const [credited] = await tx.select({ cents: sql<number>`coalesce(sum(${invoiceCredits.amountCents}), 0)::int` }).from(invoiceCredits).where(eq(invoiceCredits.invoiceId, invoiceId))
  const totals = invoiceTotals(lines.map(l => l.amountCents), inv.discountCents, credited?.cents ?? 0)
  const paidCents = paid?.cents ?? 0
  const status = inv.status === 'issued' || inv.status === 'paid'
    ? (paidCents >= totals.totalCents ? 'paid' as const : 'issued' as const)
    : inv.status
  const [after] = await tx.update(invoices)
    .set({ subtotalCents: totals.subtotalCents, discountCents: totals.discountCents, creditedCents: totals.creditedCents, totalCents: totals.totalCents, paidCents, status, updatedAt: new Date() })
    .where(eq(invoices.id, invoiceId)).returning()
  return after!
}

/** Starts a draft invoice holding everything unbilled on the matter (up to `through`, when given). */
export async function createDraft(tx: Tx, input: { matterId: string, through?: string }, userId: string | null) {
  const [matter] = await tx.select().from(matters).where(eq(matters.id, input.matterId)).for('update').limit(1)
  if (!matter) throw fail(404, 'Matter not found')
  const [open] = await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.matterId, matter.id), eq(invoices.status, 'draft'))).limit(1)
  if (open) throw fail(409, 'This matter already has a draft invoice. Open that one instead.')

  const time = matter.billingMode === 'flat_fee'
    ? []
    : await tx.select().from(timeEntries).where(unbilledTime(matter.id, input.through)).orderBy(asc(timeEntries.workedOn), asc(timeEntries.createdAt)).for('update')
  const costs = await tx.select().from(expenses).where(unbilledExpenses(matter.id, input.through)).orderBy(asc(expenses.incurredOn), asc(expenses.createdAt)).for('update')
  const flat = await flatFeeDue(tx, matter)
  if (!time.length && !costs.length && !flat) throw fail(409, 'There is nothing unbilled on this matter.')

  const [inv] = await tx.insert(invoices).values({ matterId: matter.id, clientId: matter.clientId, createdBy: userId }).returning()
  const lines: (typeof invoiceLines.$inferInsert)[] = []
  if (flat) lines.push({ invoiceId: inv!.id, kind: 'flat_fee', description: matter.title, amountCents: flat })
  for (const t of time) {
    lines.push({ invoiceId: inv!.id, kind: 'time', timeEntryId: t.id, date: t.workedOn, description: t.description, minutes: t.minutes, rateCents: t.rateCents, amountCents: timeValueCents(t.minutes, t.rateCents) })
  }
  for (const e of costs) {
    lines.push({ invoiceId: inv!.id, kind: 'expense', expenseId: e.id, date: e.incurredOn, description: e.description || e.category || 'Expense', amountCents: e.amountCents })
  }
  await tx.insert(invoiceLines).values(lines)
  if (time.length) await tx.update(timeEntries).set({ invoiceId: inv!.id }).where(inArray(timeEntries.id, time.map(t => t.id)))
  if (costs.length) await tx.update(expenses).set({ invoiceId: inv!.id }).where(inArray(expenses.id, costs.map(e => e.id)))
  return await recalcInvoice(tx, inv!.id)
}

/** Loads an invoice row for changing, insisting on the status the change needs. */
export async function lockInvoice(tx: Tx, id: string, need?: 'draft' | 'open') {
  const [inv] = await tx.select().from(invoices).where(eq(invoices.id, id)).for('update').limit(1)
  if (!inv) throw fail(404, 'Invoice not found')
  if (need === 'draft' && inv.status !== 'draft') throw fail(409, 'This invoice has been issued and can no longer be edited. Void it to make changes.')
  if (need === 'open' && inv.status !== 'issued' && inv.status !== 'paid') throw fail(409, inv.status === 'draft' ? 'Issue the invoice first.' : 'This invoice is void.')
  return inv
}

/** Puts the time and expenses on an invoice back among unbilled work. */
async function releaseEntries(tx: Tx, invoiceId: string) {
  await tx.update(timeEntries).set({ invoiceId: null }).where(eq(timeEntries.invoiceId, invoiceId))
  await tx.update(expenses).set({ invoiceId: null }).where(eq(expenses.invoiceId, invoiceId))
}

/** Gives a draft its number and dates and freezes it. */
export async function issueInvoice(tx: Tx, id: string, today: string) {
  const inv = await lockInvoice(tx, id, 'draft')
  const [line] = await tx.select({ id: invoiceLines.id }).from(invoiceLines).where(eq(invoiceLines.invoiceId, id)).limit(1)
  if (!line) throw fail(409, 'This invoice has no lines.')
  const issuedOn = inv.issuedOn ?? today
  const { termsDays } = await loadInvoiceSettings(tx)
  await tx.update(invoices).set({
    status: 'issued',
    number: await nextInvoiceNumber(tx),
    issuedOn,
    dueOn: inv.dueOn ?? addDays(issuedOn, termsDays)
  }).where(eq(invoices.id, id))
  return await recalcInvoice(tx, id)
}

/**
 * Takes an amount off what is still owed on an issued invoice, without money
 * coming in. Nothing goes in the books. Writing off the whole balance settles the invoice.
 */
export async function writeOffInvoice(tx: Tx, id: string, input: { amountCents: number, reason: string, date: string, bankTransactionId?: string | null }, userId: string | null) {
  const inv = await lockInvoice(tx, id, 'open')
  const balance = inv.totalCents - inv.paidCents
  if (balance <= 0) throw fail(409, 'Nothing is owed on this invoice.')
  if (input.amountCents > balance) throw fail(400, 'That is more than the balance due on this invoice.')
  // Settling the whole rest (as when a deposit came in short) leaves the link nothing to ask for; it is closed afterwards.
  if (input.amountCents < balance) {
    const [link] = await tx.select({ id: paymentLinks.id }).from(paymentLinks).where(and(eq(paymentLinks.invoiceId, id), eq(paymentLinks.status, 'open'))).limit(1)
    if (link) throw fail(409, 'This invoice has an online payment link for the full balance. Turn the link off first, then write the amount off.')
  }
  const [credit] = await tx.insert(invoiceCredits).values({ invoiceId: id, creditedOn: input.date, amountCents: input.amountCents, reason: input.reason, bankTransactionId: input.bankTransactionId ?? null, createdBy: userId }).returning()
  return { credit: credit!, invoice: await recalcInvoice(tx, id) }
}

/** Takes back a write-off made here. One copied from Clio is changed in Clio. */
export async function removeWriteOff(tx: Tx, id: string, creditId: string) {
  await lockInvoice(tx, id, 'open')
  const [credit] = await tx.select().from(invoiceCredits).where(and(eq(invoiceCredits.id, creditId), eq(invoiceCredits.invoiceId, id))).limit(1)
  if (!credit) throw fail(404, 'Write-off not found')
  if (credit.clioId != null) throw fail(409, 'This credit was copied from Clio and cannot be removed here.')
  await tx.delete(invoiceCredits).where(eq(invoiceCredits.id, creditId))
  return { credit, invoice: await recalcInvoice(tx, id) }
}

/** Cancels an issued invoice. Its number stays used; its work becomes unbilled again. */
export async function voidInvoice(tx: Tx, id: string, reason: string) {
  const inv = await lockInvoice(tx, id, 'open')
  if (inv.paidCents > 0) throw fail(409, 'Payments have been recorded on this invoice. Remove them before voiding it.')
  await releaseEntries(tx, id)
  const [after] = await tx.update(invoices).set({ status: 'void', voidReason: reason, updatedAt: new Date() }).where(eq(invoices.id, id)).returning()
  return after!
}

/** Throws away a draft. Nothing was sent, so nothing needs to be kept. */
export async function deleteDraft(tx: Tx, id: string) {
  const inv = await lockInvoice(tx, id, 'draft')
  await releaseEntries(tx, id)
  await tx.delete(invoices).where(eq(invoices.id, id))
  return inv
}

/** Changes a draft's line, and the time entry or expense behind it, as one edit. */
export async function updateLine(tx: Tx, invoiceId: string, lineId: string, input: { description?: string, minutes?: number, rateCents?: number | null, amountCents?: number }) {
  await lockInvoice(tx, invoiceId, 'draft')
  const [line] = await tx.select().from(invoiceLines).where(and(eq(invoiceLines.id, lineId), eq(invoiceLines.invoiceId, invoiceId))).limit(1)
  if (!line) throw fail(404, 'Line not found')
  const set: Partial<typeof invoiceLines.$inferInsert> = {}
  if (input.description !== undefined) set.description = input.description

  if (line.kind === 'time') {
    const minutes = input.minutes ?? line.minutes ?? 0
    const rateCents = input.rateCents !== undefined ? input.rateCents : line.rateCents
    Object.assign(set, { minutes, rateCents, amountCents: timeValueCents(minutes, rateCents) })
    if (line.timeEntryId) {
      await tx.update(timeEntries).set({ minutes, rateCents, ...(input.description !== undefined ? { description: input.description } : {}), updatedAt: new Date() })
        .where(eq(timeEntries.id, line.timeEntryId))
    }
  }
  else if (input.amountCents !== undefined) {
    if (line.kind !== 'adjustment' && input.amountCents <= 0) throw fail(400, 'Enter an amount above zero')
    set.amountCents = input.amountCents
    if (line.kind === 'expense' && line.expenseId) {
      await tx.update(expenses).set({ amountCents: input.amountCents, updatedAt: new Date() }).where(eq(expenses.id, line.expenseId))
    }
  }
  if (line.kind === 'expense' && line.expenseId && input.description !== undefined) {
    await tx.update(expenses).set({ description: input.description, updatedAt: new Date() }).where(eq(expenses.id, line.expenseId))
  }
  await tx.update(invoiceLines).set(set).where(eq(invoiceLines.id, lineId))
  return await recalcInvoice(tx, invoiceId)
}

/** Takes a line off a draft. The time or expense behind it goes back to unbilled. */
export async function removeLine(tx: Tx, invoiceId: string, lineId: string) {
  await lockInvoice(tx, invoiceId, 'draft')
  const [line] = await tx.delete(invoiceLines).where(and(eq(invoiceLines.id, lineId), eq(invoiceLines.invoiceId, invoiceId))).returning()
  if (!line) throw fail(404, 'Line not found')
  if (line.timeEntryId) await tx.update(timeEntries).set({ invoiceId: null }).where(eq(timeEntries.id, line.timeEntryId))
  if (line.expenseId) await tx.update(expenses).set({ invoiceId: null }).where(eq(expenses.id, line.expenseId))
  return await recalcInvoice(tx, invoiceId)
}

/** Everything the invoice screen and the printed invoice show. */
export async function loadInvoice(db: Db | Tx, id: string) {
  const [row] = await db.select({
    invoice: invoices,
    matterNumber: matters.number,
    matterTitle: matters.title,
    clientName: contacts.displayName,
    clientAddress: contacts.address,
    clientEmail: contacts.email,
    clientType: contacts.type,
    clientFirstName: contacts.firstName
  }).from(invoices)
    .innerJoin(matters, eq(matters.id, invoices.matterId))
    .innerJoin(contacts, eq(contacts.id, invoices.clientId))
    .where(eq(invoices.id, id)).limit(1)
  if (!row) throw fail(404, 'Invoice not found')
  const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id))
    .orderBy(sql`case ${invoiceLines.kind} when 'flat_fee' then 0 when 'time' then 1 when 'expense' then 2 else 3 end`, asc(invoiceLines.date), asc(invoiceLines.createdAt))
  const paid = await db.select().from(payments).where(eq(payments.invoiceId, id)).orderBy(asc(payments.receivedOn), asc(payments.createdAt))
  const emails = await db.select().from(emailLog).where(eq(emailLog.invoiceId, id)).orderBy(desc(emailLog.at))
  // The open online payment link, else the latest one, so a paid or cancelled link still shows.
  const [paymentLink] = await db.select().from(paymentLinks).where(eq(paymentLinks.invoiceId, id))
    .orderBy(sql`case ${paymentLinks.status} when 'open' then 0 else 1 end`, desc(paymentLinks.createdAt)).limit(1)
  const credits = await db.select().from(invoiceCredits).where(eq(invoiceCredits.invoiceId, id)).orderBy(asc(invoiceCredits.creditedOn), asc(invoiceCredits.createdAt))
  return { ...row, lines, payments: paid, credits, emails, paymentLink: paymentLink ?? null, unpaidCosts: await unpaidVendorCosts(db, id) }
}

/**
 * Costs on an invoice whose vendor has not been paid yet: the client would be
 * billed before the firm knows what it cost. One in another currency is only
 * an estimate until it is paid, and once it is invoiced it can no longer be
 * changed to what the payment actually cost.
 */
export async function unpaidVendorCosts(db: Db | Tx, invoiceId: string) {
  const rows = [...await db.execute<{ line_id: string, bill_id: string, vendor: string, number: string | null, description: string, amount_cents: number, currency: string, foreign_amount: string | null, paid_cents: number, marked_paid_on: string | null }>(sql`
    select il.id as line_id, b.id as bill_id, c.display_name as vendor, b.number, il.description, il.amount_cents, b.currency, bl.foreign_amount, b.paid_cents, b.marked_paid_on::text
    from invoice_lines il
    join bill_lines bl on bl.expense_id = il.expense_id
    join bills b on b.id = bl.bill_id
    join contacts c on c.id = b.vendor_id
    where il.invoice_id = ${invoiceId} and il.expense_id is not null and b.status = 'open'
    order by il.date, il.created_at`)]
  return rows.map(r => ({
    lineId: r.line_id, billId: r.bill_id, vendor: r.vendor, number: r.number, description: r.description, amountCents: Number(r.amount_cents),
    currency: r.currency, foreignAmount: r.foreign_amount == null ? null : Number(r.foreign_amount),
    /** In another currency with nothing paid: the dollars on the invoice are a guess. */
    estimated: r.currency !== 'USD' && Number(r.paid_cents) === 0,
    markedPaidOn: r.marked_paid_on
  }))
}
