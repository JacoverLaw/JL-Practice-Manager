import { asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { appSettings, bankMatches, journalEntries, journalLines, ledgerAccounts } from '../db/schema'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export type SystemAccount = 'operating_bank' | 'trust_bank' | 'client_trust_funds' | 'fee_income' | 'reimbursed_costs'
  | 'client_costs_advanced' | 'client_costs_paid' | 'credit_card' | 'opening_balances'
  | 'payroll_liabilities' | 'officer_salary' | 'staff_wages' | 'payroll_taxes' | 'payroll_fees' | 'employee_benefits'
  | 'merchant_fees' | 'due_to_shareholder' | 'retained_earnings'

/** Accounts only the Trust screens may post to, so the trust ledger and the books can never drift apart. */
export const TRUST_ONLY_ACCOUNTS: readonly string[] = ['trust_bank', 'client_trust_funds']

export interface PostLine {
  /** One of the app's own accounts by role, or any account by id. */
  account: SystemAccount | { id: string }
  debitCents?: number
  creditCents?: number
  matterId?: string | null
  clientId?: string | null
}

export const ledgerFail = (statusCode: number, statusMessage: string) => {
  // Outside the server (tests) there is no createError; a plain Error carries the same message.
  const make = (globalThis as any).createError as undefined | ((o: object) => Error)
  return make ? make({ statusCode, statusMessage }) : Object.assign(new Error(statusMessage), { statusCode, statusMessage })
}

/** Today in the firm's time zone, as YYYY-MM-DD. */
export function firmToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date())
}

/** The date through which the books are closed, or null while everything is open. */
export async function lockedThrough(db: Db | Tx): Promise<string | null> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, 'books')).limit(1)
  return (row?.value as { lockedThrough?: string | null } | undefined)?.lockedThrough ?? null
}

export const longDate = (d: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))

/** Refuses anything dated inside a closed period. */
export async function mustBeOpen(tx: Tx, date: string) {
  const lock = await lockedThrough(tx)
  if (lock && date <= lock) throw ledgerFail(409, `The books are closed through ${longDate(lock)}, so nothing dated on or before then can change. Use a later date, or reopen the period under Accounting.`)
}

/**
 * Writes one balanced entry to the books and returns its id. The database
 * checks the balance again when the transaction commits.
 */
export async function postEntry(tx: Tx, input: { date: string, memo: string, source: 'trust' | 'payment' | 'manual' | 'bank' | 'bill' | 'payroll', userId: string | null, lines: PostLine[] }) {
  const debit = input.lines.reduce((n, l) => n + (l.debitCents ?? 0), 0)
  const credit = input.lines.reduce((n, l) => n + (l.creditCents ?? 0), 0)
  if (debit !== credit || debit <= 0) throw ledgerFail(500, 'The entry does not balance, so nothing was saved.')
  await mustBeOpen(tx, input.date)
  const keys = [...new Set(input.lines.map(l => l.account).filter((a): a is SystemAccount => typeof a === 'string'))]
  const accounts = keys.length
    ? await tx.select({ id: ledgerAccounts.id, key: ledgerAccounts.systemKey }).from(ledgerAccounts).where(inArray(ledgerAccounts.systemKey, keys))
    : []
  const idOf = new Map(accounts.map(a => [a.key, a.id]))
  const [entry] = await tx.insert(journalEntries).values({ date: input.date, memo: input.memo, source: input.source, createdBy: input.userId }).returning()
  await tx.insert(journalLines).values(input.lines.map((l) => {
    const accountId = typeof l.account === 'string' ? idOf.get(l.account) : l.account.id
    if (!accountId) throw ledgerFail(500, `The books have no "${String(l.account)}" account.`)
    return { entryId: entry!.id, accountId, debitCents: l.debitCents ?? 0, creditCents: l.creditCents ?? 0, matterId: l.matterId ?? null, clientId: l.clientId ?? null }
  }))
  return entry!.id
}

/** Undoes an entry with a second one that swaps its debits and credits. */
export async function reverseEntry(tx: Tx, entryId: string, input: { date: string, memo: string, userId: string | null }) {
  const [original] = await tx.select().from(journalEntries).where(eq(journalEntries.id, entryId)).limit(1)
  if (!original) throw ledgerFail(404, 'Entry not found')
  const [already] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.reversesId, entryId)).limit(1)
  if (already) throw ledgerFail(409, 'This entry has already been reversed.')
  await mustBeOpen(tx, input.date)
  const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, entryId))
  // A line tied to a bank transaction is what says that money really moved; release the tie first.
  const [tied] = await tx.select({ id: bankMatches.journalLineId }).from(bankMatches).where(inArray(bankMatches.journalLineId, lines.map(l => l.id))).limit(1)
  if (tied) throw ledgerFail(409, 'This is matched to a bank transaction. Undo the match on the Bank tab first.')
  const [entry] = await tx.insert(journalEntries).values({ date: input.date, memo: input.memo, source: original.source, reversesId: entryId, createdBy: input.userId }).returning()
  await tx.insert(journalLines).values(lines.map(l => ({
    entryId: entry!.id, accountId: l.accountId, debitCents: l.creditCents, creditCents: l.debitCents, matterId: l.matterId, clientId: l.clientId
  })))
  return entry!.id
}

/** Each account with its total debits and credits, and the balance on its natural side. */
export async function accountBalances(db: Db | Tx) {
  const rows = await db.select({
    id: ledgerAccounts.id,
    code: ledgerAccounts.code,
    name: ledgerAccounts.name,
    type: ledgerAccounts.type,
    systemKey: ledgerAccounts.systemKey,
    debitCents: sql<number>`coalesce(sum(${journalLines.debitCents}), 0)::bigint`.mapWith(Number),
    creditCents: sql<number>`coalesce(sum(${journalLines.creditCents}), 0)::bigint`.mapWith(Number)
  }).from(ledgerAccounts)
    .leftJoin(journalLines, eq(journalLines.accountId, ledgerAccounts.id))
    .groupBy(ledgerAccounts.id)
    .orderBy(asc(ledgerAccounts.code))
  return rows.map(r => ({
    ...r,
    balanceCents: r.type === 'asset' || r.type === 'expense' ? r.debitCents - r.creditCents : r.creditCents - r.debitCents
  }))
}

/** The latest entries with their lines, newest first. */
export async function recentEntries(db: Db | Tx, limit = 200) {
  const entries = await db.select().from(journalEntries).orderBy(desc(journalEntries.date), desc(journalEntries.createdAt)).limit(limit)
  if (!entries.length) return []
  const lines = await db.select({
    entryId: journalLines.entryId,
    code: ledgerAccounts.code,
    account: ledgerAccounts.name,
    debitCents: journalLines.debitCents,
    creditCents: journalLines.creditCents
  }).from(journalLines)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.accountId))
    .where(inArray(journalLines.entryId, entries.map(e => e.id)))
    .orderBy(desc(journalLines.debitCents), asc(ledgerAccounts.code))
  return entries.map(e => ({ ...e, lines: lines.filter(l => l.entryId === e.id) }))
}
