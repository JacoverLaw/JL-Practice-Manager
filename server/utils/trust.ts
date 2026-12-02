import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { contacts, expenses, invoiceLines, invoices, journalLines, ledgerAccounts, matters, payments, trustTransactions } from '../db/schema'
import { splitPayment } from '#shared/billing'
import { formatCents } from '#shared/practice'
import { firmToday, ledgerFail, postEntry, reverseEntry } from './ledger'
import { lockInvoice, recalcInvoice } from './billing'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** What one client matter holds in trust right now. */
export async function trustBalance(db: Db | Tx, matterId: string): Promise<number> {
  const [row] = await db.select({ cents: sql<number>`coalesce(sum(${trustTransactions.amountCents}), 0)::bigint`.mapWith(Number) })
    .from(trustTransactions).where(eq(trustTransactions.matterId, matterId))
  return row?.cents ?? 0
}

/** Turns the database's refusal of an overdraft into a message a person can act on. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  }
  catch (e: any) {
    const text = `${e?.message ?? ''} ${e?.cause?.message ?? ''}`
    if (text.includes('would fall below zero')) {
      throw ledgerFail(409, 'That would take this matter\'s trust balance below zero on some day, so it was not saved. Check the date and the amount.')
    }
    throw e
  }
}

function checkDate(date: string) {
  if (date > firmToday()) throw ledgerFail(400, 'Trust entries cannot be dated in the future.')
}

async function lockMatter(tx: Tx, matterId: string) {
  // One trust change at a time for a matter, so two withdrawals cannot both see the same balance.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${matterId}, 0))`)
  const [matter] = await tx.select({ id: matters.id, clientId: matters.clientId, title: matters.title }).from(matters).where(eq(matters.id, matterId)).limit(1)
  if (!matter) throw ledgerFail(404, 'Matter not found')
  return matter
}

export interface TrustEntry {
  matterId: string
  kind: 'deposit' | 'disbursement'
  date: string
  /** Always positive; the kind says which way the money moved. */
  amountCents: number
  party: string
  method: string
  reference?: string | null
  memo: string
}

/** Records money received into trust, or paid out of it, for one matter. */
export async function recordTrust(tx: Tx, input: TrustEntry, userId: string | null) {
  checkDate(input.date)
  const matter = await lockMatter(tx, input.matterId)
  const who = { matterId: matter.id, clientId: matter.clientId }
  if (input.kind === 'disbursement') {
    const balance = await trustBalance(tx, matter.id)
    if (input.amountCents > balance) {
      throw ledgerFail(409, balance > 0
        ? `This matter holds ${formatCents(balance)} in trust, which is less than ${formatCents(input.amountCents)}.`
        : 'This matter holds no money in trust.')
    }
  }
  const entryId = await postEntry(tx, {
    date: input.date,
    memo: `Trust ${input.kind}: ${input.memo}`,
    source: 'trust',
    userId,
    lines: input.kind === 'deposit'
      ? [{ account: 'trust_bank', debitCents: input.amountCents, ...who }, { account: 'client_trust_funds', creditCents: input.amountCents, ...who }]
      : [{ account: 'client_trust_funds', debitCents: input.amountCents, ...who }, { account: 'trust_bank', creditCents: input.amountCents, ...who }]
  })
  const [row] = await guarded(() => tx.insert(trustTransactions).values({
    ...who,
    kind: input.kind,
    date: input.date,
    amountCents: input.kind === 'deposit' ? input.amountCents : -input.amountCents,
    party: input.party,
    method: input.method,
    reference: input.reference || null,
    memo: input.memo,
    journalEntryId: entryId,
    createdBy: userId
  }).returning())
  return row!
}

/**
 * Pays an issued invoice out of the matter's trust money: the trust ledger
 * goes down, the operating account goes up, and the invoice shows the payment.
 */
export async function payInvoiceFromTrust(tx: Tx, invoiceId: string, input: { receivedOn: string, amountCents: number, reference?: string | null, notes?: string | null }, userId: string | null) {
  checkDate(input.receivedOn)
  const inv = await lockInvoice(tx, invoiceId, 'open')
  const matter = await lockMatter(tx, inv.matterId)
  const who = { matterId: matter.id, clientId: matter.clientId }
  const balance = await trustBalance(tx, matter.id)
  if (input.amountCents > balance) {
    throw ledgerFail(409, balance > 0
      ? `This matter holds only ${formatCents(balance)} in trust.`
      : 'This matter holds no money in trust.')
  }
  const label = `invoice ${inv.number ?? ''}`.trim()
  const trustEntry = await postEntry(tx, {
    date: input.receivedOn, memo: `Trust transfer to operating for ${label}`, source: 'trust', userId,
    lines: [{ account: 'client_trust_funds', debitCents: input.amountCents, ...who }, { account: 'trust_bank', creditCents: input.amountCents, ...who }]
  })
  const [txn] = await guarded(() => tx.insert(trustTransactions).values({
    ...who,
    kind: 'invoice_payment',
    date: input.receivedOn,
    amountCents: -input.amountCents,
    party: 'Jacover Law (operating account)',
    method: 'transfer',
    reference: input.reference || null,
    memo: `Payment of ${label}`,
    invoiceId,
    journalEntryId: trustEntry,
    createdBy: userId
  }).returning())
  const payEntry = await postPaymentEntry(tx, { invoiceId, date: input.receivedOn, amountCents: input.amountCents, label, ...who }, userId)
  const [payment] = await tx.insert(payments).values({
    invoiceId, receivedOn: input.receivedOn, amountCents: input.amountCents, method: 'trust',
    reference: input.reference || null, notes: input.notes || null,
    trustTransactionId: txn!.id, journalEntryId: payEntry, createdBy: userId
  }).returning()
  return payment!
}

/**
 * How much of the invoice is client costs, and how much of that earlier
 * payments have already repaid. Amounts paid in Clio have no entry in the
 * books; they are taken to have gone to costs first, like every payment here.
 */
async function costPosition(tx: Tx, invoiceId: string) {
  const [inv] = await tx.select({ totalCents: invoices.totalCents }).from(invoices).where(eq(invoices.id, invoiceId)).limit(1)
  const [lines] = await tx.select({ cents: sql<number>`coalesce(sum(${invoiceLines.amountCents}) filter (where ${invoiceLines.kind} = 'expense'), 0)::bigint`.mapWith(Number) })
    .from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId))
  const costsDueCents = Math.max(0, Math.min(lines?.cents ?? 0, inv?.totalCents ?? 0))
  // Soft costs are overhead passed on. Every other cost line is money the firm advanced.
  const [soft] = await tx.select({ cents: sql<number>`coalesce(sum(${invoiceLines.amountCents}), 0)::bigint`.mapWith(Number) })
    .from(invoiceLines).innerJoin(expenses, eq(expenses.id, invoiceLines.expenseId))
    .where(and(eq(invoiceLines.invoiceId, invoiceId), eq(invoiceLines.kind, 'expense'), eq(expenses.kind, 'soft')))
  const advancedDueCents = Math.max(0, costsDueCents - (soft?.cents ?? 0))
  const [booked] = await tx.select({ cents: sql<number>`coalesce(sum(${journalLines.creditCents}), 0)::bigint`.mapWith(Number) })
    .from(payments)
    .innerJoin(journalLines, eq(journalLines.entryId, payments.journalEntryId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.accountId))
    .where(and(eq(payments.invoiceId, invoiceId), inArray(ledgerAccounts.systemKey, ['reimbursed_costs', 'client_costs_advanced'])))
  const [unbooked] = await tx.select({ cents: sql<number>`coalesce(sum(${payments.amountCents}), 0)::bigint`.mapWith(Number) })
    .from(payments).where(and(eq(payments.invoiceId, invoiceId), sql`${payments.journalEntryId} is null`))
  return { costsDueCents, advancedDueCents, costsAlreadyCents: Math.min(costsDueCents, (booked?.cents ?? 0) + (unbooked?.cents ?? 0)) }
}

/**
 * Books money arriving in the operating account against an invoice, divided
 * between reimbursed costs and fees. Call it before the payment row is saved.
 */
/**
 * Enters a receipt on an invoice in the books. `surchargeCents` is a card fee
 * the client paid on top (online payments): it reaches the bank with the
 * payment but is not applied to the invoice, so it offsets merchant fees.
 */
export async function postPaymentEntry(tx: Tx, input: { invoiceId: string, date: string, amountCents: number, label: string, matterId: string, clientId: string, surchargeCents?: number }, userId: string | null) {
  const who = { matterId: input.matterId, clientId: input.clientId }
  const { costsDueCents, advancedDueCents, costsAlreadyCents } = await costPosition(tx, input.invoiceId)
  const { feeCents, advanceCents, passedOnCents } = splitPayment(input.amountCents, costsDueCents, costsAlreadyCents, advancedDueCents)
  return await postEntry(tx, {
    date: input.date, memo: `Payment received on ${input.label}`, source: 'payment', userId,
    lines: [
      { account: 'operating_bank', debitCents: input.amountCents + (input.surchargeCents ?? 0), ...who },
      ...(feeCents > 0 ? [{ account: 'fee_income' as const, creditCents: feeCents, ...who }] : []),
      ...(advanceCents > 0 ? [{ account: 'client_costs_advanced' as const, creditCents: advanceCents, ...who }] : []),
      ...(passedOnCents > 0 ? [{ account: 'reimbursed_costs' as const, creditCents: passedOnCents, ...who }] : []),
      ...(input.surchargeCents ? [{ account: 'merchant_fees' as const, creditCents: input.surchargeCents }] : [])
    ]
  })
}

async function insertReversal(tx: Tx, original: typeof trustTransactions.$inferSelect, reason: string, userId: string | null) {
  const [already] = await tx.select({ id: trustTransactions.id }).from(trustTransactions).where(eq(trustTransactions.reversesId, original.id)).limit(1)
  if (already) throw ledgerFail(409, 'This has already been reversed.')
  const today = firmToday()
  const entryId = await reverseEntry(tx, original.journalEntryId, { date: today, memo: `Reversal: ${reason}`, userId })
  const [row] = await guarded(() => tx.insert(trustTransactions).values({
    matterId: original.matterId,
    clientId: original.clientId,
    kind: 'reversal',
    date: today,
    amountCents: -original.amountCents,
    party: original.party,
    method: original.method,
    reference: original.reference,
    memo: reason,
    invoiceId: original.invoiceId,
    reversesId: original.id,
    journalEntryId: entryId,
    createdBy: userId
  }).returning())
  return row!
}

/** Undoes a deposit or disbursement entered by mistake. The original stays on the ledger. */
export async function reverseTrust(tx: Tx, id: string, reason: string, userId: string | null) {
  const [found] = await tx.select().from(trustTransactions).where(eq(trustTransactions.id, id)).limit(1)
  if (!found) throw ledgerFail(404, 'Trust entry not found')
  await lockMatter(tx, found.matterId)
  if (found.kind === 'reversal') throw ledgerFail(409, 'A reversal cannot itself be reversed. Enter the deposit or disbursement again instead.')
  if (found.kind === 'invoice_payment') throw ledgerFail(409, 'This paid an invoice. Remove the payment on the invoice and the money returns to trust.')
  return await insertReversal(tx, found, reason, userId)
}

/**
 * Removes a payment from an invoice. The entry in the books is reversed, and
 * money that came from trust goes back to the matter's trust balance.
 */
export async function removePayment(tx: Tx, paymentId: string, userId: string | null, reverseOn: string = firmToday()) {
  const [before] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update').limit(1)
  if (!before) throw ledgerFail(404, 'Payment not found')
  await lockInvoice(tx, before.invoiceId)
  await tx.delete(payments).where(eq(payments.id, paymentId))
  if (before.journalEntryId) {
    await reverseEntry(tx, before.journalEntryId, { date: reverseOn, memo: 'Payment removed', userId })
  }
  if (before.trustTransactionId) {
    const [txn] = await tx.select().from(trustTransactions).where(eq(trustTransactions.id, before.trustTransactionId)).limit(1)
    await lockMatter(tx, txn!.matterId)
    await insertReversal(tx, txn!, 'Invoice payment removed', userId)
  }
  const invoice = await recalcInvoice(tx, before.invoiceId)
  return { before, invoice }
}

export interface TrustBalanceRow {
  matterId: string
  matterNumber: string
  matterTitle: string
  clientId: string
  clientName: string
  balanceCents: number
  lastActivity: string
  entries: number
}

/** Every matter that has ever held trust money, with what it holds now. */
export async function trustBalances(db: Db | Tx): Promise<TrustBalanceRow[]> {
  const rows = await db.select({
    matterId: matters.id,
    matterNumber: matters.number,
    matterTitle: matters.title,
    clientId: contacts.id,
    clientName: contacts.displayName,
    balanceCents: sql<number>`sum(${trustTransactions.amountCents})::bigint`.mapWith(Number),
    lastActivity: sql<string>`max(${trustTransactions.date})::text`,
    entries: sql<number>`count(*)::int`
  }).from(trustTransactions)
    .innerJoin(matters, eq(matters.id, trustTransactions.matterId))
    .innerJoin(contacts, eq(contacts.id, trustTransactions.clientId))
    .groupBy(matters.id, contacts.id)
    .orderBy(contacts.displayName, matters.title)
  return rows
}

/**
 * Trust entries, newest first. Each carries the matter's balance after it and
 * whether a later entry reversed it.
 */
export async function trustEntries(db: Db | Tx, filter: { matterId?: string, clientId?: string, limit: number }) {
  const reversal = sql`(select r.id from trust_transactions r where r.reverses_id = "trust_transactions"."id")`
  return await db.select({
    id: trustTransactions.id,
    matterId: trustTransactions.matterId,
    matterTitle: matters.title,
    clientId: trustTransactions.clientId,
    clientName: contacts.displayName,
    kind: trustTransactions.kind,
    date: trustTransactions.date,
    amountCents: trustTransactions.amountCents,
    party: trustTransactions.party,
    method: trustTransactions.method,
    reference: trustTransactions.reference,
    memo: trustTransactions.memo,
    invoiceId: trustTransactions.invoiceId,
    invoiceNumber: invoices.number,
    reversesId: trustTransactions.reversesId,
    reversedById: sql<string | null>`${reversal}`,
    balanceCents: sql<number>`sum(${trustTransactions.amountCents}) over (partition by ${trustTransactions.matterId} order by ${trustTransactions.date}, ${trustTransactions.createdAt}, ${trustTransactions.amountCents} desc, ${trustTransactions.id})::bigint`.mapWith(Number),
    createdAt: trustTransactions.createdAt
  }).from(trustTransactions)
    .innerJoin(matters, eq(matters.id, trustTransactions.matterId))
    .innerJoin(contacts, eq(contacts.id, trustTransactions.clientId))
    .leftJoin(invoices, eq(invoices.id, trustTransactions.invoiceId))
    .where(and(
      filter.matterId ? eq(trustTransactions.matterId, filter.matterId) : undefined,
      filter.clientId ? eq(trustTransactions.clientId, filter.clientId) : undefined
    ))
    .orderBy(desc(trustTransactions.date), desc(trustTransactions.createdAt), trustTransactions.amountCents, desc(trustTransactions.id))
    .limit(filter.limit)
}
