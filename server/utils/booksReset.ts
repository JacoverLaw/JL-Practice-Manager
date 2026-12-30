/**
 * Clears the trial entries made before the books here begin (CUTOVER_DAY):
 * books entries, bank lines and bank reconciliations. Everything about the
 * work itself stays: clients, matters, time, expenses, invoices, vendor bills
 * and the payments on both. Those payments then stand without a books entry,
 * exactly like the ones copied from Clio, because 2026 is in Clio's books.
 */
import { and, asc, eq, inArray, isNotNull, lt, ne, or, sql } from 'drizzle-orm'
import { bankAccounts, bankMatches, bankReconciliations, bankTransactions, billPayments, journalEntries, journalLines, payments, payrollRuns, plaidAccounts, trustTransactions } from '../db/schema'
import { unmatchedBookLines } from './bank'
import { CUTOVER_DAY, LAST_CLIO_DAY } from './cutover'
import { ledgerFail, lockedThrough, longDate } from './ledger'
import { loadWiseFeed, saveWiseFeed } from './wiseFeed'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Typed by the owner before anything is deleted. */
export const BOOKS_RESET_PHRASE = 'CLEAR 2026 BOOKS'

/** The database refuses to delete these one by one; the guard is lifted only for this. */
const GUARDED = ['journal_entries', 'journal_lines']

/**
 * Entries dated before the books begin. An entry and its reversal go together
 * even when they fall on either side of that day: one alone would leave the
 * books off by its amount.
 */
async function oldEntries(db: Db | Tx): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    with recursive old as (
      select id, reverses_id from journal_entries where date < ${CUTOVER_DAY}
      union
      select e.id, e.reverses_id from journal_entries e join old on e.reverses_id = old.id or e.id = old.reverses_id
    ) select id from old`)
  return [...rows].map(r => r.id)
}

const oldLine = lt(bankTransactions.postedOn, CUTOVER_DAY)

/** Reasons the 2026 books cannot be cleared as things stand, each saying what to do. */
async function blockersFor(db: Db | Tx, ids: string[]): Promise<string[]> {
  const out: string[] = []
  const lock = await lockedThrough(db)
  if (lock && lock > LAST_CLIO_DAY) out.push(`The books are closed through ${longDate(lock)}. Clearing 2026 would change balances in a closed period.`)
  if (await db.$count(bankReconciliations, sql`${bankReconciliations.statementDate} >= ${CUTOVER_DAY}`)) out.push('A bank statement from after 2026 has been reconciled. Clearing 2026 would change the balance it agreed to.')

  const trust = await db.$count(trustTransactions, or(lt(trustTransactions.date, CUTOVER_DAY), ids.length ? inArray(trustTransactions.journalEntryId, ids) : undefined))
  if (trust) out.push('Client trust money was recorded here in 2026. Trust records are never cleared this way.')
  if (ids.length && await db.$count(payrollRuns, inArray(payrollRuns.journalEntryId, ids))) out.push('A payroll run was entered here in 2026. This does not clear payroll.')

  if (ids.length) {
    const [found] = await db.select({ n: sql<number>`count(distinct ${bankTransactions.id})::int` }).from(bankTransactions)
      .leftJoin(bankMatches, eq(bankMatches.bankTransactionId, bankTransactions.id))
      .leftJoin(journalLines, eq(journalLines.id, bankMatches.journalLineId))
      .where(or(
        and(sql`${bankTransactions.postedOn} >= ${CUTOVER_DAY}`, or(inArray(journalLines.entryId, ids), inArray(bankTransactions.journalEntryId, ids))),
        and(oldLine, isNotNull(journalLines.entryId), sql`${journalLines.entryId} not in ${ids}`)
      ))
    const crossing = found?.n ?? 0
    if (crossing) out.push(`${crossing} bank ${crossing === 1 ? 'line is' : 'lines are'} matched to an entry on the other side of ${longDate(CUTOVER_DAY)}. Undo ${crossing === 1 ? 'that match' : 'those matches'} on the Bank tab first.`)
  }
  return out
}

/** What clearing would delete, and what to look at first. Changes nothing. */
export async function booksResetPreview(db: Db | Tx) {
  const ids = await oldEntries(db)
  const old = new Set(ids)
  // Recorded in 2026 with no bank line yet: they reach the bank in 2027, with nothing left here to match.
  const inTransit: { date: string, memo: string, account: string, amountCents: number }[] = []
  for (const a of await db.select().from(bankAccounts).where(ne(bankAccounts.kind, 'trust')).orderBy(asc(bankAccounts.name))) {
    for (const l of await unmatchedBookLines(db, a.ledgerAccountId)) {
      if (old.has(l.entryId)) inTransit.push({ date: l.date, memo: l.memo, account: a.name, amountCents: l.in ? l.amountCents : -l.amountCents })
    }
  }
  return {
    phrase: BOOKS_RESET_PHRASE,
    cutoverDay: CUTOVER_DAY,
    entries: ids.length,
    bankLines: await db.$count(bankTransactions, oldLine),
    reconciliations: await db.$count(bankReconciliations, lt(bankReconciliations.statementDate, CUTOVER_DAY)),
    unreviewed: await db.$count(bankTransactions, and(oldLine, eq(bankTransactions.status, 'new'))),
    inTransit: inTransit.sort((a, b) => a.date.localeCompare(b.date)),
    blockers: await blockersFor(db, ids)
  }
}

/** Deletes the 2026 books and bank lines. Run inside one transaction: it all happens or none of it does. */
export async function clearOldBooks(tx: Tx) {
  // Nothing may be posted between looking and deleting.
  await tx.execute(sql`lock table journal_entries, journal_lines, bank_transactions, bank_matches in share row exclusive mode`)
  const ids = await oldEntries(tx)
  const [blocker] = await blockersFor(tx, ids)
  if (blocker) throw ledgerFail(409, blocker)

  // Deleting a bank line releases its matches, and the feed line, payments and credits that point to it.
  const lines = await tx.delete(bankTransactions).where(oldLine).returning({ id: bankTransactions.id })
  const reconciliations = await tx.delete(bankReconciliations).where(lt(bankReconciliations.statementDate, CUTOVER_DAY)).returning({ id: bankReconciliations.id })
  let paymentsKept = 0
  let billPaymentsKept = 0
  if (ids.length) {
    paymentsKept = (await tx.update(payments).set({ journalEntryId: null }).where(inArray(payments.journalEntryId, ids)).returning({ id: payments.id })).length
    billPaymentsKept = (await tx.update(billPayments).set({ journalEntryId: null }).where(inArray(billPayments.journalEntryId, ids)).returning({ id: billPayments.id })).length
    // A failure rolls all of this back, the guards included.
    for (const t of GUARDED) await tx.execute(sql.raw(`alter table "${t}" disable trigger user`))
    await tx.delete(journalLines).where(inArray(journalLines.entryId, ids))
    await tx.delete(journalEntries).where(inArray(journalEntries.id, ids))
    for (const t of GUARDED) await tx.execute(sql.raw(`alter table "${t}" enable trigger user`))
  }

  // The feeds read back over days already seen, so they must not start before the books do.
  await tx.update(plaidAccounts).set({ startsOn: CUTOVER_DAY }).where(and(isNotNull(plaidAccounts.bankAccountId), lt(plaidAccounts.startsOn, CUTOVER_DAY)))
  const wise = await loadWiseFeed(tx)
  if (!wise.startsOn || wise.startsOn < CUTOVER_DAY) await saveWiseFeed(tx, { startsOn: CUTOVER_DAY })

  return { entries: ids.length, bankLines: lines.length, reconciliations: reconciliations.length, paymentsKept, billPaymentsKept }
}
