/**
 * Reading a year's profit and loss, by month, as Clio Accounting (or most
 * accounting programs) exports it: account names down the left, one column per
 * month, section headings for income and expenses, and "Total" rows that are
 * left out so nothing is counted twice.
 */
import { z } from 'zod'
import { parseAmount, parseCsv } from './bank'

export type HistoryKind = 'income' | 'expense'

export interface HistoryLine {
  name: string
  kind: HistoryKind
  /** Twelve amounts, January first, on the account's usual side (an expense is positive). */
  cents: number[]
}

export interface HistoryFile {
  year: number
  /** Months (1 to 12) that had a column in the file. */
  months: number[]
  lines: HistoryLine[]
  /** Rows that were read past, with why. */
  skipped: { row: number, name: string, reason: string }[]
  /** Totals the file itself gave, where it had them, to check the reading against. */
  fileTotals: { incomeCents: number | null, expenseCents: number | null }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** "Jan 2026", "January 2026", "Jan-26", "2026-01", "01/2026", "Jan 1 - Jan 31, 2026". Null when the cell is not a month. */
export function parseMonthHeading(cell: string): { year: number, month: number } | null {
  const v = cell.trim().toLowerCase()
  let m = /^(\d{4})-(\d{1,2})$/.exec(v)
  if (m) return ok(Number(m[1]), Number(m[2]))
  m = /^(\d{1,2})\/(\d{4})$/.exec(v)
  if (m) return ok(Number(m[2]), Number(m[1]))
  m = /^([a-z]{3})[a-z]*\.?[\s-]+(?:\d{1,2}\s*[-–]\s*[a-z]{3}[a-z]*\.?\s+\d{1,2},?\s*)?'?(\d{2}|\d{4})$/.exec(v)
  if (m) {
    const month = MONTHS.indexOf(m[1]!) + 1
    if (!month) return null
    const y = Number(m[2])
    return ok(y < 100 ? 2000 + y : y, month)
  }
  return null
}
const ok = (year: number, month: number) => month >= 1 && month <= 12 && year >= 2000 && year < 2100 ? { year, month } : null

const SKIP = /^(total\b|net\b|gross\b)/i
const INCOME = /\b(income|revenue|sales)\b/i
const EXPENSE = /\b(expenses?|costs?)\b/i

/** Which section a heading row starts, if it names one. "Other expenses" and "Cost of sales" are expenses. */
function sectionOf(name: string): HistoryKind | null {
  if (EXPENSE.test(name)) return 'expense'
  if (INCOME.test(name)) return 'income'
  return null
}

export function parseHistoryFile(text: string): HistoryFile {
  const table = parseCsv(text)
  const headerAt = table.findIndex(r => r.filter(c => parseMonthHeading(c)).length >= 2)
  if (headerAt < 0) throw new Error('No month columns were found. Export the profit and loss with one column per month.')
  const header = table[headerAt]!
  const cols: { col: number, month: number }[] = []
  let year: number | null = null
  header.forEach((cell, col) => {
    const h = parseMonthHeading(cell)
    if (!h) return
    if (year == null) year = h.year
    if (h.year !== year) return
    if (!cols.some(c => c.month === h.month)) cols.push({ col, month: h.month })
  })
  const totalCol = header.findIndex(c => /^total\b/i.test(c.trim()))

  const lines: HistoryLine[] = []
  const skipped: HistoryFile['skipped'] = []
  const fileTotals: HistoryFile['fileTotals'] = { incomeCents: null, expenseCents: null }
  let kind: HistoryKind | null = null
  let heading: string | null = null
  for (let r = headerAt + 1; r < table.length; r++) {
    const row = table[r]!
    const nameCol = row.findIndex(c => c.trim() !== '' && parseAmount(c) == null)
    const name = nameCol >= 0 ? row[nameCol]!.trim() : ''
    const amounts = cols.map(c => parseAmount(row[c.col] ?? ''))
    const hasAmounts = amounts.some(a => a != null)
    if (!name) continue
    if (SKIP.test(name)) {
      // Keep the file's own section totals, to check against.
      const total = sumRow(amounts)
      const rest = name.replace(/^total\s*(for\s*)?/i, '').trim().toLowerCase()
      if (/^total\b/i.test(name) && hasAmounts && heading && kind && rest === heading) {
        if (kind === 'income') fileTotals.incomeCents = total
        else fileTotals.expenseCents = total
      }
      if (hasAmounts) skipped.push({ row: r + 1, name, reason: 'a total' })
      continue
    }
    if (!hasAmounts) {
      // A heading that names a section starts it; a group heading inside one (say "Office expenses" under "Expenses") does not.
      const section = sectionOf(name)
      if (section && (section !== kind || !heading)) {
        kind = section
        heading = name.toLowerCase()
      }
      continue
    }
    if (!kind) {
      skipped.push({ row: r + 1, name, reason: 'not under an income or expense heading' })
      continue
    }
    const cents = Array.from({ length: 12 }, () => 0)
    cols.forEach((c, i) => {
      cents[c.month - 1] = amounts[i] ?? 0
    })
    if (cents.every(c => c === 0)) {
      if (totalCol >= 0 && (parseAmount(row[totalCol] ?? '') ?? 0) !== 0) skipped.push({ row: r + 1, name, reason: 'has a total but no monthly amounts' })
      continue
    }
    const same = lines.find(l => l.name === name && l.kind === kind)
    if (same) same.cents = same.cents.map((c, i) => c + cents[i]!)
    else lines.push({ name, kind, cents })
  }
  return { year: year!, months: cols.map(c => c.month).sort((a, b) => a - b), lines, skipped, fileTotals }
}
const sumRow = (amounts: (number | null)[]) => amounts.reduce<number>((n, a) => n + (a ?? 0), 0)

/** "4000 Legal fees", "4000 - Legal fees", "Legal fees (4000)" all match account 4000 or "legal fees". */
export function historyNameKey(name: string): { code: string | null, name: string } {
  const v = name.trim()
  let m = /^(\d{3,6})\s*[-–:.]?\s*(.*)$/.exec(v)
  if (m) return { code: m[1]!, name: norm(m[2]!) }
  m = /^(.*?)\s*\((\d{3,6})\)$/.exec(v)
  if (m) return { code: m[2]!, name: norm(m[1]!) }
  return { code: null, name: norm(v) }
}
const norm = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim()

/** The app account a line from the file most likely is: same code, else same name, of the same kind. */
export function guessHistoryAccount(line: { name: string, kind: HistoryKind }, accounts: { id: string, code: string, name: string, type: string }[]): string | null {
  const key = historyNameKey(line.name)
  const pool = accounts.filter(a => a.type === line.kind)
  if (key.code) {
    const byCode = pool.find(a => a.code === key.code)
    if (byCode) return byCode.id
  }
  return pool.find(a => norm(a.name) === key.name)?.id ?? null
}

export const SaveHistory = z.object({
  year: z.number().int().min(2000).max(2099),
  source: z.string().max(200).default(''),
  lines: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    kind: z.enum(['income', 'expense']),
    accountId: z.uuid().nullable(),
    cents: z.array(z.number().int()).length(12)
  })).max(500)
})
export type SaveHistoryInput = z.infer<typeof SaveHistory>
