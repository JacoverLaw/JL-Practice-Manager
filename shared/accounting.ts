import { z } from 'zod'

export const ACCOUNT_TYPES = [
  { value: 'asset', label: 'Asset', plural: 'Assets' },
  { value: 'liability', label: 'Liability', plural: 'Liabilities' },
  { value: 'equity', label: 'Equity', plural: 'Equity' },
  { value: 'income', label: 'Income', plural: 'Income' },
  { value: 'expense', label: 'Expense', plural: 'Expenses' }
] as const
export type AccountType = typeof ACCOUNT_TYPES[number]['value']

/** Assets and expenses grow with debits; the rest grow with credits. */
export const isDebitNormal = (type: AccountType) => type === 'asset' || type === 'expense'
export const naturalBalance = (type: AccountType, debitCents: number, creditCents: number) =>
  isDebitNormal(type) ? debitCents - creditCents : creditCents - debitCents

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01')
const code = z.string().trim().regex(/^\d{3,6}$/, 'Use a number of 3 to 6 digits')

export const AccountCreate = z.object({
  code,
  name: z.string().trim().min(1, 'Name the account').max(120),
  type: z.enum(['asset', 'liability', 'equity', 'income', 'expense'])
})

export const AccountUpdate = z.object({
  code,
  name: z.string().trim().min(1, 'Name the account').max(120),
  archived: z.boolean()
}).partial()

const amount = z.number().int().min(0).max(100_000_000_00)

/** An entry typed in by hand. Each line is a debit or a credit, never both. */
export const JournalEntryInput = z.object({
  date: isoDate,
  memo: z.string().trim().min(1, 'Say what the entry is for').max(500),
  lines: z.array(z.object({
    accountId: z.string().uuid(),
    debitCents: amount.default(0),
    creditCents: amount.default(0)
  })).min(2, 'An entry needs at least two lines').max(100)
}).superRefine((entry, ctx) => {
  entry.lines.forEach((l, i) => {
    if ((l.debitCents > 0) === (l.creditCents > 0)) ctx.addIssue({ code: 'custom', path: ['lines', i], message: 'Each line needs a debit or a credit, not both' })
  })
  const debit = entry.lines.reduce((n, l) => n + l.debitCents, 0)
  const credit = entry.lines.reduce((n, l) => n + l.creditCents, 0)
  if (debit !== credit) ctx.addIssue({ code: 'custom', path: ['lines'], message: 'Debits and credits must be equal' })
})

export const ReportRange = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  format: z.enum(['json', 'csv']).default('json')
})

export const REPORT_PERIODS = [
  { value: 'this_year', label: 'This year' },
  { value: 'last_year', label: 'Last year' },
  { value: 'this_quarter', label: 'This quarter' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom' }
] as const
export type ReportPeriod = typeof REPORT_PERIODS[number]['value']

const pad = (n: number) => String(n).padStart(2, '0')
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()

/** The first and last day of a named period, relative to `today` (YYYY-MM-DD). */
export function periodRange(period: Exclude<ReportPeriod, 'custom'>, today: string): { from?: string, to: string } {
  const y = Number(today.slice(0, 4))
  const m = Number(today.slice(5, 7))
  switch (period) {
    case 'this_year': return { from: `${y}-01-01`, to: `${y}-12-31` }
    case 'last_year': return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` }
    case 'this_quarter': {
      const q = Math.floor((m - 1) / 3) * 3 + 1
      return { from: `${y}-${pad(q)}-01`, to: `${y}-${pad(q + 2)}-${pad(lastDay(y, q + 2))}` }
    }
    case 'this_month': return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}` }
    case 'last_month': {
      const [ly, lm] = m === 1 ? [y - 1, 12] : [y, m - 1]
      return { from: `${ly}-${pad(lm)}-01`, to: `${ly}-${pad(lm)}-${pad(lastDay(ly, lm))}` }
    }
    case 'all': return { to: today }
  }
}

/** Cents as a plain decimal for spreadsheets: 123456 becomes "1234.56". */
export const csvMoney = (cents: number) => (cents / 100).toFixed(2)

/** Rows as CSV text, quoting where needed and defusing cells a spreadsheet would run as a formula. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows.map(row => row.map((cell) => {
    let text = cell == null ? '' : String(cell)
    // A plain negative number is data, not a formula.
    if (typeof cell === 'string' && /^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }).join(',')).join('\r\n') + '\r\n'
}

/** The reports under Reports, Accounting. */
export const ACCOUNTING_REPORTS = [
  { value: 'profit-and-loss', label: 'Profit and loss', description: 'Income less expenses for a period' },
  { value: 'balance-sheet', label: 'Balance sheet', description: 'What the firm owns and owes on a day' },
  { value: 'trial-balance', label: 'Trial balance', description: 'Every account\'s balance, for your accountant' },
  { value: 'receivables', label: 'Accounts receivable', description: 'Unpaid invoices by days past due' },
  { value: 'payables', label: 'Accounts payable', description: 'Unpaid bills by days past due' },
  { value: 'payees', label: 'Payees (1099)', description: 'What each payee was paid in a year' }
] as const
export type AccountingReport = typeof ACCOUNTING_REPORTS[number]['value']
