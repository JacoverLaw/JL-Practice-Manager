import { and, asc, desc, eq, gte, inArray, lt, lte, ne, sql } from 'drizzle-orm'
import { journalEntries, journalLines, ledgerAccounts } from '../db/schema'
import { naturalBalance, type AccountType } from '#shared/accounting'
import { TRUST_ONLY_ACCOUNTS, firmToday, ledgerFail, postEntry, reverseEntry } from './ledger'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const unique = (e: any) => `${e?.message ?? ''} ${e?.cause?.message ?? ''}`.includes('ledger_accounts_code_unique')

// ── Chart of accounts ─────────────────────────────────────────────────────

export async function createAccount(tx: Tx, input: { code: string, name: string, type: AccountType }) {
  const [clash] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(eq(ledgerAccounts.code, input.code)).limit(1)
  if (clash) throw ledgerFail(409, `Account number ${input.code} is already in use.`)
  const [row] = await tx.insert(ledgerAccounts).values(input).returning()
  return row!
}

export async function updateAccount(tx: Tx, id: string, input: { code?: string, name?: string, archived?: boolean }) {
  const [before] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, id)).for('update').limit(1)
  if (!before) throw ledgerFail(404, 'Account not found')
  if (input.archived && !before.archived) {
    if (before.systemKey) throw ledgerFail(409, 'The app posts to this account by itself, so it cannot be archived.')
    const [sum] = await tx.select({ net: sql<number>`coalesce(sum(${journalLines.debitCents} - ${journalLines.creditCents}), 0)::bigint`.mapWith(Number) })
      .from(journalLines).where(eq(journalLines.accountId, id))
    if (sum?.net) throw ledgerFail(409, 'This account still has a balance. Move the balance out with a journal entry before archiving it.')
  }
  if (input.code && input.code !== before.code) {
    const [clash] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.code, input.code), ne(ledgerAccounts.id, id))).limit(1)
    if (clash) throw ledgerFail(409, `Account number ${input.code} is already in use.`)
  }
  try {
    const [after] = await tx.update(ledgerAccounts).set(input).where(eq(ledgerAccounts.id, id)).returning()
    return { before, after: after! }
  }
  catch (e) {
    if (unique(e)) throw ledgerFail(409, `Account number ${input.code} is already in use.`)
    throw e
  }
}

// ── Entries typed in by hand ──────────────────────────────────────────────

export async function postManualEntry(tx: Tx, input: { date: string, memo: string, lines: { accountId: string, debitCents: number, creditCents: number }[] }, userId: string | null) {
  if (input.date > firmToday()) throw ledgerFail(400, 'Entries cannot be dated in the future.')
  const ids = [...new Set(input.lines.map(l => l.accountId))]
  const accounts = await tx.select().from(ledgerAccounts).where(inArray(ledgerAccounts.id, ids))
  if (accounts.length !== ids.length) throw ledgerFail(400, 'One of the accounts no longer exists.')
  const trust = accounts.find(a => a.systemKey && TRUST_ONLY_ACCOUNTS.includes(a.systemKey))
  if (trust) throw ledgerFail(409, `"${trust.name}" changes only through the Trust screens, so that every dollar stays tied to a client matter.`)
  const archived = accounts.find(a => a.archived)
  if (archived) throw ledgerFail(409, `"${archived.name}" is archived. Restore it or choose another account.`)
  return await postEntry(tx, {
    date: input.date, memo: input.memo, source: 'manual', userId,
    lines: input.lines.map(l => ({ account: { id: l.accountId }, debitCents: l.debitCents, creditCents: l.creditCents }))
  })
}

/** Undoes an entry that was typed in by hand. Entries the app made are undone where they were made. */
export async function reverseManualEntry(tx: Tx, id: string, reason: string, userId: string | null) {
  const [entry] = await tx.select().from(journalEntries).where(eq(journalEntries.id, id)).for('update').limit(1)
  if (!entry) throw ledgerFail(404, 'Entry not found')
  if (entry.source !== 'manual') {
    throw ledgerFail(409, entry.source === 'trust'
      ? 'This entry came from Trust. Reverse it on the matter\'s trust ledger.'
      : entry.source === 'bank'
        ? 'This entry came from a bank transaction. Undo it on the Bank tab.'
        : entry.source === 'bill'
          ? 'This entry came from paying a bill. Remove the payment on the bill instead.'
          : entry.source === 'payroll'
            ? 'This entry came from a payroll run. Void the run on the Payroll tab instead.'
            : 'This entry came from an invoice payment. Remove the payment on the invoice instead.')
  }
  if (entry.reversesId) throw ledgerFail(409, 'A reversal cannot itself be reversed. Enter the original again instead.')
  return await reverseEntry(tx, id, { date: firmToday(), memo: `Reversal of "${entry.memo}": ${reason}`, userId })
}

/** Entries with their lines, newest first, each marked if a later entry reversed it. */
export async function listEntries(db: Db | Tx, filter: { from?: string, to?: string, limit?: number } = {}) {
  const entries = await db.select({
    id: journalEntries.id,
    date: journalEntries.date,
    memo: journalEntries.memo,
    source: journalEntries.source,
    reversesId: journalEntries.reversesId,
    reversedById: sql<string | null>`(select r.id from journal_entries r where r.reverses_id = "journal_entries"."id")`,
    createdAt: journalEntries.createdAt
  }).from(journalEntries)
    .where(and(filter.from ? gte(journalEntries.date, filter.from) : undefined, filter.to ? lte(journalEntries.date, filter.to) : undefined))
    .orderBy(desc(journalEntries.date), desc(journalEntries.createdAt), desc(journalEntries.id))
    .limit(filter.limit ?? 500)
  if (!entries.length) return []
  const lines = await db.select({
    entryId: journalLines.entryId,
    accountId: journalLines.accountId,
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

// ── Reports ───────────────────────────────────────────────────────────────

export interface AccountTotal {
  id: string
  code: string
  name: string
  type: AccountType
  systemKey: string | null
  archived: boolean
  debitCents: number
  creditCents: number
  /** On the account's natural side: positive is the usual direction. */
  balanceCents: number
}

/** Every account with its debits and credits dated within the range (either end may be open). */
export async function accountTotals(db: Db | Tx, range: { from?: string, to?: string } = {}): Promise<AccountTotal[]> {
  const inRange = and(range.from ? gte(journalEntries.date, range.from) : undefined, range.to ? lte(journalEntries.date, range.to) : undefined)
  const sums = db.select({
    accountId: journalLines.accountId,
    debit: sql<number>`sum(${journalLines.debitCents})`.as('debit'),
    credit: sql<number>`sum(${journalLines.creditCents})`.as('credit')
  }).from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(inRange)
    .groupBy(journalLines.accountId)
    .as('sums')
  const rows = await db.select({
    id: ledgerAccounts.id,
    code: ledgerAccounts.code,
    name: ledgerAccounts.name,
    type: ledgerAccounts.type,
    systemKey: ledgerAccounts.systemKey,
    archived: ledgerAccounts.archived,
    debitCents: sql<number>`coalesce(${sums.debit}, 0)::bigint`.mapWith(Number),
    creditCents: sql<number>`coalesce(${sums.credit}, 0)::bigint`.mapWith(Number)
  }).from(ledgerAccounts)
    .leftJoin(sums, eq(sums.accountId, ledgerAccounts.id))
    .orderBy(asc(ledgerAccounts.code))
  return rows.map(r => ({ ...r, balanceCents: naturalBalance(r.type, r.debitCents, r.creditCents) }))
}

const sum = (rows: { balanceCents: number }[]) => rows.reduce((n, r) => n + r.balanceCents, 0)
/** Reports list only accounts with something to show. */
const active = (r: AccountTotal) => r.debitCents !== r.creditCents

/** Income less expenses for a period, cash basis: money counts on the day it moved. */
export async function profitAndLoss(db: Db | Tx, range: { from?: string, to: string }) {
  const totals = await accountTotals(db, range)
  const income = totals.filter(a => a.type === 'income' && active(a))
  const expenses = totals.filter(a => a.type === 'expense' && active(a))
  const incomeCents = sum(income)
  const expenseCents = sum(expenses)
  return { ...range, income, expenses, incomeCents, expenseCents, netCents: incomeCents - expenseCents }
}

/**
 * What the firm owns and owes at the end of a day. Earnings are not closed
 * into equity by an entry; they are worked out here, split into the year in
 * progress and the years before it.
 */
export async function balanceSheet(db: Db | Tx, asOf: string) {
  const yearStart = `${asOf.slice(0, 4)}-01-01`
  const [toDate, thisYear] = await Promise.all([accountTotals(db, { to: asOf }), accountTotals(db, { from: yearStart, to: asOf })])
  const earned = (rows: AccountTotal[]) => sum(rows.filter(a => a.type === 'income')) - sum(rows.filter(a => a.type === 'expense'))
  const assets = toDate.filter(a => a.type === 'asset' && active(a))
  const liabilities = toDate.filter(a => a.type === 'liability' && active(a))
  const equity = toDate.filter(a => a.type === 'equity' && active(a))
  const currentEarningsCents = earned(thisYear)
  const priorEarningsCents = earned(toDate) - currentEarningsCents
  const assetCents = sum(assets)
  const liabilityCents = sum(liabilities)
  const equityCents = sum(equity) + priorEarningsCents + currentEarningsCents
  return {
    asOf, assets, liabilities, equity, priorEarningsCents, currentEarningsCents,
    assetCents, liabilityCents, equityCents,
    balances: assetCents === liabilityCents + equityCents
  }
}

/** Every account's net debit or credit at the end of a day. The two columns must total the same. */
export async function trialBalance(db: Db | Tx, asOf: string) {
  const rows = (await accountTotals(db, { to: asOf })).filter(active).map((a) => {
    const net = a.debitCents - a.creditCents
    return { id: a.id, code: a.code, name: a.name, type: a.type, debitCents: net > 0 ? net : 0, creditCents: net < 0 ? -net : 0 }
  })
  const debitCents = rows.reduce((n, r) => n + r.debitCents, 0)
  const creditCents = rows.reduce((n, r) => n + r.creditCents, 0)
  return { asOf, rows, debitCents, creditCents, balances: debitCents === creditCents }
}

/** One account's entries in date order, with the balance before the first and after each. */
export async function accountRegister(db: Db | Tx, accountId: string, range: { from?: string, to?: string } = {}) {
  const [account] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, accountId)).limit(1)
  if (!account) throw ledgerFail(404, 'Account not found')
  let openingCents = 0
  if (range.from) {
    const [before] = await db.select({
      debit: sql<number>`coalesce(sum(${journalLines.debitCents}), 0)::bigint`.mapWith(Number),
      credit: sql<number>`coalesce(sum(${journalLines.creditCents}), 0)::bigint`.mapWith(Number)
    }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(eq(journalLines.accountId, accountId), lt(journalEntries.date, range.from)))
    openingCents = naturalBalance(account.type, before?.debit ?? 0, before?.credit ?? 0)
  }
  const rows = await db.select({
    lineId: journalLines.id,
    entryId: journalEntries.id,
    date: journalEntries.date,
    memo: journalEntries.memo,
    source: journalEntries.source,
    debitCents: journalLines.debitCents,
    creditCents: journalLines.creditCents,
    /** The other side of the entry, so the register reads like a bank statement. */
    against: sql<string>`(select coalesce(string_agg(distinct a.name, ', '), '') from journal_lines o join ledger_accounts a on a.id = o.account_id
      where o.entry_id = "journal_lines"."entry_id" and o.account_id <> "journal_lines"."account_id")`
  }).from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.accountId, accountId), range.from ? gte(journalEntries.date, range.from) : undefined, range.to ? lte(journalEntries.date, range.to) : undefined))
    .orderBy(asc(journalEntries.date), asc(journalEntries.createdAt), asc(journalLines.id))
  let running = openingCents
  const lines = rows.map((r) => {
    running += naturalBalance(account.type, r.debitCents, r.creditCents)
    return { ...r, balanceCents: running }
  })
  return { account, ...range, openingCents, closingCents: running, lines }
}
