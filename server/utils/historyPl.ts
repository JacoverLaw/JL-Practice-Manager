/**
 * Past years' profit and loss, by month, brought in from Clio Accounting so
 * reports can show a year earlier next to the books. Kept apart from the
 * books: nothing here is ever an entry, and nothing in the books reads it.
 */
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm'
import { historyPl, ledgerAccounts } from '../db/schema'
import { guessHistoryAccount, type HistoryFile, type HistoryKind, type SaveHistoryInput } from '#shared/historyPl'
import { accountTotals, profitAndLoss } from './accounting'
import { ledgerFail } from './ledger'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const pad = (n: number) => String(n).padStart(2, '0')

async function incomeExpenseAccounts(db: Db | Tx) {
  const rows = await db.select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, type: ledgerAccounts.type, archived: ledgerAccounts.archived })
    .from(ledgerAccounts).orderBy(asc(ledgerAccounts.code))
  return rows.filter(a => a.type === 'income' || a.type === 'expense')
}

/** A read file, each line with the account it most likely belongs to here, and what is already saved for that year. */
export async function previewHistory(db: Db | Tx, file: HistoryFile) {
  const accounts = await incomeExpenseAccounts(db)
  const saved = await savedYears(db)
  return {
    ...file,
    lines: file.lines.map(l => ({ ...l, accountId: guessHistoryAccount(l, accounts.filter(a => !a.archived)) })),
    accounts: accounts.filter(a => !a.archived),
    alreadySaved: saved.find(y => y.year === file.year) ?? null
  }
}

/** Replaces everything saved for the year with these lines. */
export async function saveHistory(tx: Tx, input: SaveHistoryInput, userId: string | null) {
  const accounts = await incomeExpenseAccounts(tx)
  for (const l of input.lines) {
    if (l.accountId && !accounts.some(a => a.id === l.accountId && a.type === l.kind)) throw ledgerFail(400, `"${l.name}" is set to an account that is not ${l.kind === 'income' ? 'an income' : 'an expense'} account.`)
  }
  await tx.delete(historyPl).where(eq(historyPl.year, input.year))
  // Two lines of the same name and kind are added together.
  const merged = new Map<string, SaveHistoryInput['lines'][number]>()
  for (const l of input.lines) {
    const key = `${l.kind}|${l.name}`
    const had = merged.get(key)
    if (had) had.cents = had.cents.map((c, i) => c + l.cents[i]!)
    else merged.set(key, { ...l, cents: [...l.cents] })
  }
  const rows = [...merged.values()].flatMap(l => l.cents.map((amountCents, i) => ({
    year: input.year, month: i + 1, name: l.name, kind: l.kind, accountId: l.accountId, amountCents, source: input.source, importedBy: userId
  })).filter(r => r.amountCents !== 0))
  if (rows.length) await tx.insert(historyPl).values(rows)
  return await yearSummary(tx, input.year)
}

export async function deleteHistory(tx: Tx, year: number) {
  await tx.delete(historyPl).where(eq(historyPl.year, year))
}

/** Each year saved, with its totals, where it came from and when. */
export async function savedYears(db: Db | Tx) {
  return await db.select({
    year: historyPl.year,
    lines: sql<number>`count(distinct (${historyPl.kind}, ${historyPl.name}))::int`,
    incomeCents: sql<number>`coalesce(sum(${historyPl.amountCents}) filter (where ${historyPl.kind} = 'income'), 0)::bigint`.mapWith(Number),
    expenseCents: sql<number>`coalesce(sum(${historyPl.amountCents}) filter (where ${historyPl.kind} = 'expense'), 0)::bigint`.mapWith(Number),
    unmatched: sql<number>`count(distinct (${historyPl.kind}, ${historyPl.name})) filter (where ${historyPl.accountId} is null)::int`,
    source: sql<string>`max(${historyPl.source})`,
    importedAt: sql<string>`max(${historyPl.importedAt})`
  }).from(historyPl).groupBy(historyPl.year).orderBy(asc(historyPl.year))
}

async function yearSummary(db: Db | Tx, year: number) {
  return (await savedYears(db)).find(y => y.year === year) ?? null
}

/** The saved year as lines of twelve months, for looking at again. */
export async function historyYear(db: Db | Tx, year: number) {
  const rows = await db.select({
    name: historyPl.name, kind: historyPl.kind, accountId: historyPl.accountId, month: historyPl.month, amountCents: historyPl.amountCents
  }).from(historyPl).where(eq(historyPl.year, year)).orderBy(asc(historyPl.kind), asc(historyPl.name))
  const lines = new Map<string, { name: string, kind: HistoryKind, accountId: string | null, cents: number[] }>()
  for (const r of rows) {
    const key = `${r.kind}|${r.name}`
    if (!lines.has(key)) lines.set(key, { name: r.name, kind: r.kind as HistoryKind, accountId: r.accountId, cents: Array.from({ length: 12 }, () => 0) })
    lines.get(key)!.cents[r.month - 1]! += r.amountCents
  }
  return [...lines.values()]
}

/**
 * The months of saved history a date range covers. History is kept by whole
 * month, so a month counts when its first day falls in the range.
 */
export function historyMonths(range: { from?: string, to: string }) {
  const from = range.from ?? '2000-01-01'
  return { first: `${from.slice(0, 7)}-01` < from ? nextMonth(from) : `${from.slice(0, 7)}-01`, last: `${range.to.slice(0, 7)}-01` }
}
function nextMonth(day: string) {
  const y = Number(day.slice(0, 4))
  const m = Number(day.slice(5, 7))
  return m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`
}

async function historyTotals(db: Db | Tx, range: { from?: string, to: string }) {
  const { first, last } = historyMonths(range)
  const monthStart = sql<string>`make_date(${historyPl.year}, ${historyPl.month}, 1)`
  return await db.select({
    kind: historyPl.kind,
    name: historyPl.name,
    accountId: historyPl.accountId,
    cents: sql<number>`sum(${historyPl.amountCents})::bigint`.mapWith(Number)
  }).from(historyPl)
    .where(and(gte(monthStart, first), lte(monthStart, last)))
    .groupBy(historyPl.kind, historyPl.name, historyPl.accountId)
}

const yearBack = (d: string) => {
  const y = Number(d.slice(0, 4)) - 1
  // 29 February a year back is the 28th.
  return d.slice(5) === '02-29' ? `${y}-02-28` : `${y}${d.slice(4)}`
}

export interface ComparedRow { id: string, code: string, name: string, balanceCents: number, priorCents: number, fromClio: boolean }

/**
 * Profit and loss for a period next to the same period a year earlier. The
 * earlier figures are the books for that period plus any history saved from
 * Clio Accounting for its months. A line from Clio that matches no account
 * here is shown under its own name.
 */
export async function profitAndLossCompared(db: Db | Tx, range: { from?: string, to: string }) {
  const current = await profitAndLoss(db, range)
  const prior = { from: range.from ? yearBack(range.from) : undefined, to: yearBack(range.to) }
  const [books, history] = await Promise.all([accountTotals(db, prior), range.from ? historyTotals(db, prior) : Promise.resolve([])])

  const build = (kind: HistoryKind) => {
    const rows = new Map<string, ComparedRow>()
    for (const a of kind === 'income' ? current.income : current.expenses) rows.set(a.id, { id: a.id, code: a.code, name: a.name, balanceCents: a.balanceCents, priorCents: 0, fromClio: false })
    for (const a of books.filter(b => b.type === kind && b.debitCents !== b.creditCents)) {
      const row = rows.get(a.id) ?? { id: a.id, code: a.code, name: a.name, balanceCents: 0, priorCents: 0, fromClio: false }
      row.priorCents += a.balanceCents
      rows.set(a.id, row)
    }
    for (const h of history.filter(x => x.kind === kind)) {
      const acct = h.accountId ? books.find(b => b.id === h.accountId) : undefined
      const id = acct ? acct.id : `clio:${h.name}`
      const row = rows.get(id) ?? (acct
        ? { id: acct.id, code: acct.code, name: acct.name, balanceCents: 0, priorCents: 0, fromClio: false }
        : { id, code: '', name: h.name, balanceCents: 0, priorCents: 0, fromClio: true })
      row.priorCents += h.cents
      rows.set(id, row)
    }
    // Accounts here by number, then lines from Clio that match none, by name.
    return [...rows.values()].sort((a, b) => Number(a.fromClio) - Number(b.fromClio) || a.code.localeCompare(b.code) || a.name.localeCompare(b.name))
  }
  const income = build('income')
  const expenses = build('expense')
  const total = (rows: ComparedRow[], k: 'balanceCents' | 'priorCents') => rows.reduce((n, r) => n + r[k], 0)
  const priorIncomeCents = total(income, 'priorCents')
  const priorExpenseCents = total(expenses, 'priorCents')
  return {
    ...current,
    income,
    expenses,
    prior: {
      ...prior,
      incomeCents: priorIncomeCents,
      expenseCents: priorExpenseCents,
      netCents: priorIncomeCents - priorExpenseCents,
      /** True when some of the earlier figures came from Clio Accounting. */
      usesHistory: history.length > 0
    }
  }
}
