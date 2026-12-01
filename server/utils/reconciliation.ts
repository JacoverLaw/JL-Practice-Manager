import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm'
import { contacts, journalEntries, journalLines, ledgerAccounts, matters, trustReconciliationItems, trustReconciliations, trustTransactions } from '../db/schema'
import { reconciliationFigures, type ReconciliationFigures } from '#shared/trust'
import { firmToday, ledgerFail } from './ledger'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export interface ReconciliationMatter { matterId: string, matterTitle: string, clientName: string, balanceCents: number }
export interface ReconciliationResult extends ReconciliationFigures { matters: ReconciliationMatter[] }

/** Each matter's trust balance at the end of a day, leaving out matters at zero. */
export async function matterBalancesOn(db: Db | Tx, day: string): Promise<ReconciliationMatter[]> {
  const rows = await db.select({
    matterId: matters.id,
    matterTitle: matters.title,
    clientName: contacts.displayName,
    balanceCents: sql<number>`sum(${trustTransactions.amountCents})::bigint`.mapWith(Number)
  }).from(trustTransactions)
    .innerJoin(matters, eq(matters.id, trustTransactions.matterId))
    .innerJoin(contacts, eq(contacts.id, trustTransactions.clientId))
    .where(lte(trustTransactions.date, day))
    .groupBy(matters.id, contacts.id)
    .orderBy(contacts.displayName, matters.title)
  return rows.filter(r => r.balanceCents !== 0)
}

/** The IOLTA account's balance in the general books at the end of a day. */
async function booksTrustBankOn(db: Db | Tx, day: string) {
  const [row] = await db.select({ cents: sql<number>`coalesce(sum(${journalLines.debitCents} - ${journalLines.creditCents}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.accountId))
    .where(and(eq(ledgerAccounts.systemKey, 'trust_bank'), lte(journalEntries.date, day)))
  return row?.cents ?? 0
}

/**
 * Everything the reconciliation screen shows. For a draft the entries are
 * every trust entry up to the statement date that no completed reconciliation
 * has cleared, each marked ticked or not, and the figures are worked out
 * now. A completed one returns the figures saved when it was completed and
 * the entries it cleared.
 */
export async function loadReconciliation(db: Db | Tx, id: string) {
  const [rec] = await db.select().from(trustReconciliations).where(eq(trustReconciliations.id, id)).limit(1)
  if (!rec) throw ledgerFail(404, 'Reconciliation not found')
  const draft = rec.status === 'draft'
  const rows = await db.select({
    id: trustTransactions.id,
    date: trustTransactions.date,
    kind: trustTransactions.kind,
    amountCents: trustTransactions.amountCents,
    party: trustTransactions.party,
    reference: trustTransactions.reference,
    memo: trustTransactions.memo,
    matterTitle: matters.title,
    clientName: contacts.displayName,
    clearedIn: trustReconciliationItems.reconciliationId
  }).from(trustTransactions)
    .innerJoin(matters, eq(matters.id, trustTransactions.matterId))
    .innerJoin(contacts, eq(contacts.id, trustTransactions.clientId))
    .leftJoin(trustReconciliationItems, eq(trustReconciliationItems.transactionId, trustTransactions.id))
    .where(lte(trustTransactions.date, rec.statementDate))
    .orderBy(trustTransactions.date, trustTransactions.createdAt, desc(trustTransactions.amountCents), trustTransactions.id)
  // Entries cleared by some other reconciliation are settled and play no part here.
  const entries = rows.filter(r => r.clearedIn === null || r.clearedIn === id)
    .map(({ clearedIn, ...r }) => ({ ...r, cleared: clearedIn === id }))

  if (!draft) {
    return { reconciliation: rec, entries: entries.filter(e => e.cleared), outstanding: (rec.result as any)?.outstanding ?? [], ...(rec.result as ReconciliationResult) }
  }
  const byMatter = await matterBalancesOn(db, rec.statementDate)
  const figures = reconciliationFigures({
    statementCents: rec.statementBalanceCents,
    outstanding: entries.filter(e => !e.cleared).map(e => e.amountCents),
    bookCents: rows.reduce((n, r) => n + r.amountCents, 0),
    ledgerCents: byMatter.reduce((n, m) => n + m.balanceCents, 0),
    booksCents: await booksTrustBankOn(db, rec.statementDate)
  })
  return { reconciliation: rec, entries, outstanding: entries.filter(e => !e.cleared), ...figures, matters: byMatter }
}

async function lockDraft(tx: Tx, id: string) {
  const [rec] = await tx.select().from(trustReconciliations).where(eq(trustReconciliations.id, id)).for('update').limit(1)
  if (!rec) throw ledgerFail(404, 'Reconciliation not found')
  if (rec.status !== 'draft') throw ledgerFail(409, 'This reconciliation is complete and can no longer be changed.')
  return rec
}

async function checkDate(tx: Tx, day: string, exceptId?: string) {
  if (day > firmToday()) throw ledgerFail(400, 'The statement date cannot be in the future.')
  const [last] = await tx.select({ id: trustReconciliations.id, day: trustReconciliations.statementDate }).from(trustReconciliations)
    .where(eq(trustReconciliations.status, 'completed')).orderBy(desc(trustReconciliations.statementDate)).limit(1)
  if (last && last.id !== exceptId && day <= last.day) throw ledgerFail(409, `The trust account is already reconciled through ${last.day}. Choose a later statement date.`)
}

export async function startReconciliation(tx: Tx, input: { statementDate: string, statementBalanceCents: number }, userId: string | null) {
  const [open] = await tx.select({ id: trustReconciliations.id }).from(trustReconciliations).where(eq(trustReconciliations.status, 'draft')).limit(1)
  if (open) throw ledgerFail(409, 'A reconciliation is already in progress. Finish or discard it first.')
  await checkDate(tx, input.statementDate)
  const [rec] = await tx.insert(trustReconciliations).values({ ...input, createdBy: userId }).returning()
  return rec!
}

export async function updateReconciliation(tx: Tx, id: string, input: { statementDate?: string, statementBalanceCents?: number, notes?: string | null, cleared?: { ids: string[], on: boolean } }) {
  const rec = await lockDraft(tx, id)
  const statementDate = input.statementDate ?? rec.statementDate
  if (input.statementDate) await checkDate(tx, input.statementDate)
  await tx.update(trustReconciliations).set({
    statementDate,
    ...(input.statementBalanceCents !== undefined ? { statementBalanceCents: input.statementBalanceCents } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {})
  }).where(eq(trustReconciliations.id, id))

  if (input.cleared?.ids.length) {
    if (input.cleared.on) {
      const ok = await tx.select({ id: trustTransactions.id }).from(trustTransactions)
        .where(and(inArray(trustTransactions.id, input.cleared.ids), lte(trustTransactions.date, statementDate)))
      if (ok.length) await tx.insert(trustReconciliationItems).values(ok.map(t => ({ reconciliationId: id, transactionId: t.id }))).onConflictDoNothing()
    }
    else {
      await tx.delete(trustReconciliationItems).where(and(eq(trustReconciliationItems.reconciliationId, id), inArray(trustReconciliationItems.transactionId, input.cleared.ids)))
    }
  }
  // Moving the statement date back drops ticks on entries now after it.
  await tx.execute(sql`delete from trust_reconciliation_items i using trust_transactions t
    where i.reconciliation_id = ${id} and t.id = i.transaction_id and t.date > ${statementDate}`)
}

/** Fixes the reconciliation as a record. Refused unless bank, ledger and books all agree. */
export async function completeReconciliation(tx: Tx, id: string) {
  await lockDraft(tx, id)
  const { reconciliation: _r, entries: _e, outstanding, ...result } = await loadReconciliation(tx, id)
  if (!result.agrees) {
    throw ledgerFail(409, result.differenceCents !== 0
      ? 'The statement and the trust ledger still differ, so this cannot be completed yet.'
      : 'The trust ledger and the general books disagree. That should never happen; nothing was completed.')
  }
  const [after] = await tx.update(trustReconciliations)
    .set({ status: 'completed', completedAt: new Date(), result: { ...result, outstanding } })
    .where(eq(trustReconciliations.id, id)).returning()
  return after!
}

export async function discardReconciliation(tx: Tx, id: string) {
  await lockDraft(tx, id)
  await tx.delete(trustReconciliations).where(eq(trustReconciliations.id, id))
}

export async function listReconciliations(db: Db | Tx) {
  return await db.select({
    id: trustReconciliations.id,
    statementDate: trustReconciliations.statementDate,
    statementBalanceCents: trustReconciliations.statementBalanceCents,
    status: trustReconciliations.status,
    completedAt: trustReconciliations.completedAt
  }).from(trustReconciliations).orderBy(desc(trustReconciliations.statementDate))
}
