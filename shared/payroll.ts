import { z } from 'zod'
import { parseAmount, parseCsv, parseDate } from './bank'

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-31')
const amount = z.number().int().min(0).max(100_000_000)

/** One person's pay in a run, as the payroll journal shows it. */
export const PayrollEmployeeInput = z.object({
  name: z.string().trim().min(1, 'Every line needs a name').max(200),
  /** The expense account the gross pay goes to: officer salary for a shareholder, staff wages for anyone else. */
  wageAccountId: z.string().uuid('Choose a wage account for every person'),
  grossCents: amount,
  employeeTaxesCents: amount,
  /** Held back from pay for something other than tax: retirement, insurance, donations. */
  deductionsCents: amount,
  /** Expense reimbursements paid with the paycheck. Not wages, not taxed. */
  reimbursementsCents: amount,
  netPayCents: amount,
  employerTaxesCents: amount,
  /** What the firm adds on top of pay, such as a retirement match or its share of insurance. */
  employerContributionsCents: amount
})
export type PayrollEmployeeInput = z.infer<typeof PayrollEmployeeInput>

export const PayrollRunInput = z.object({
  checkDate: isoDate,
  /** The day the money left the bank, which is the day the run is entered in the books. */
  debitDate: isoDate,
  periodStart: isoDate.nullish().transform(v => v || null),
  periodEnd: isoDate.nullish().transform(v => v || null),
  bankAccountId: z.string().uuid('Choose the account Gusto takes the money from'),
  employees: z.array(PayrollEmployeeInput).min(1, 'Add at least one person').max(200),
  reimbursementAccountId: z.string().uuid().nullish().transform(v => v || null),
  /** Each separate withdrawal Gusto makes for the run, so each can be matched to its own bank line. */
  withdrawals: z.array(z.object({ label: z.string().trim().min(1).max(80), amountCents: z.number().int().min(1, 'Enter an amount').max(100_000_000) })).min(1, 'Add the withdrawal Gusto made').max(10),
  provider: z.enum(['gusto', 'manual']).default('manual'),
  fileName: z.string().trim().max(200).nullish().transform(v => v || null),
  memo: z.string().trim().max(500).nullish().transform(v => v || null)
})
export type PayrollRunInput = z.infer<typeof PayrollRunInput>

export const PayrollPreviewInput = z.object({ fileName: z.string().max(200).default(''), text: z.string().min(1, 'The file is empty').max(5_000_000) })
export const PayrollVoidInput = z.object({ reason: z.string().trim().min(1, 'Say why it is being voided').max(500) })

export interface PayrollTotals {
  grossCents: number
  employeeTaxesCents: number
  deductionsCents: number
  reimbursementsCents: number
  netPayCents: number
  employerTaxesCents: number
  employerContributionsCents: number
}
const KEYS: (keyof PayrollTotals)[] = ['grossCents', 'employeeTaxesCents', 'deductionsCents', 'reimbursementsCents', 'netPayCents', 'employerTaxesCents', 'employerContributionsCents']

export function payrollTotals(rows: PayrollTotals[]): PayrollTotals {
  const t = Object.fromEntries(KEYS.map(k => [k, 0])) as unknown as PayrollTotals
  for (const r of rows) for (const k of KEYS) t[k] += r[k]
  return t
}

/** Net pay should be gross, less taxes and deductions, plus reimbursements. Returns the difference, 0 when it adds up. */
export const netPayGap = (r: PayrollTotals) => r.grossCents - r.employeeTaxesCents - r.deductionsCents + r.reimbursementsCents - r.netPayCents

/** What Gusto normally takes from the bank for a run: net pay in one withdrawal, every tax in another. */
export function defaultWithdrawals(t: PayrollTotals) {
  return [
    { label: 'Net pay', amountCents: t.netPayCents },
    { label: 'Taxes', amountCents: t.employeeTaxesCents + t.employerTaxesCents }
  ].filter(w => w.amountCents > 0)
}

/** The firm's full cost of a run: wages, its own taxes, its contributions and reimbursements. */
export const payrollCost = (t: PayrollTotals) => t.grossCents + t.employerTaxesCents + t.employerContributionsCents + t.reimbursementsCents

export interface PayrollPlan {
  totals: PayrollTotals
  costCents: number
  withdrawnCents: number
  /** Owed by the firm after the run but not paid through Gusto, such as retirement deductions; goes to Payroll liabilities. */
  liabilityCents: number
  errors: string[]
}

/**
 * Checks a run and works out its entry in the books:
 *   debit  wages (gross), payroll taxes (employer share), benefits (employer contributions), reimbursements
 *   credit the bank, once for each withdrawal
 *   credit Payroll liabilities with whatever is owed but did not leave through Gusto.
 * The employee's own taxes and deductions are part of gross wages; they leave
 * the bank in the tax withdrawal, or stay owed in Payroll liabilities.
 */
export function payrollPlan(input: Pick<PayrollRunInput, 'employees' | 'withdrawals' | 'reimbursementAccountId'>): PayrollPlan {
  const totals = payrollTotals(input.employees)
  const costCents = payrollCost(totals)
  const withdrawnCents = input.withdrawals.reduce((n, w) => n + w.amountCents, 0)
  const liabilityCents = costCents - withdrawnCents
  const errors: string[] = []
  for (const e of input.employees) {
    const gap = netPayGap(e)
    if (gap !== 0) errors.push(`${e.name}: net pay should be gross less taxes and deductions plus reimbursements. It is off by ${(Math.abs(gap) / 100).toFixed(2)}.`)
  }
  if (costCents <= 0) errors.push('This run has no pay in it.')
  if (liabilityCents < 0) errors.push(`The withdrawals are ${(-liabilityCents / 100).toFixed(2)} more than the run costs the firm. Check the amounts.`)
  if (totals.reimbursementsCents > 0 && !input.reimbursementAccountId) errors.push('Choose the account the reimbursements are for.')
  return { totals, costCents, withdrawnCents, liabilityCents, errors }
}

// ---------------------------------------------------------------------------
// Reading Gusto's payroll report

export interface ParsedPayrollRun {
  checkDate: string
  periodStart: string | null
  periodEnd: string | null
  employees: (PayrollTotals & { name: string })[]
}
export interface ParsedPayrollFile {
  runs: ParsedPayrollRun[]
  /** Which heading each figure was read from, so the person can see what was understood. */
  columns: Record<string, string>
  skipped: { line: number, reason: string }[]
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const firstOf = (headers: string[], names: string[]) => {
  for (const n of names) {
    const i = headers.indexOf(n)
    if (i >= 0) return i
  }
  return -1
}

const NAMES = {
  name: ['employee', 'employee name', 'name', 'full name', 'team member'],
  first: ['first name', 'employee first name'],
  last: ['last name', 'employee last name'],
  checkDate: ['check date', 'pay date', 'payday', 'payment date', 'paycheck date'],
  periodStart: ['pay period start', 'pay period start date', 'period start', 'start date'],
  periodEnd: ['pay period end', 'pay period end date', 'period end', 'end date'],
  period: ['pay period', 'period'],
  gross: ['gross earnings', 'gross pay', 'total gross earnings', 'total gross pay', 'gross', 'total earnings', 'gross wages'],
  employeeTaxes: ['employee taxes', 'total employee taxes', 'employee tax', 'taxes withheld', 'employee taxes withheld'],
  employerTaxes: ['employer taxes', 'total employer taxes', 'employer tax', 'company taxes'],
  deductions: ['employee deductions', 'total employee deductions', 'deductions', 'total deductions'],
  preTax: ['pre tax deductions', 'total pre tax deductions'],
  postTax: ['post tax deductions', 'total post tax deductions'],
  contributions: ['employer contributions', 'total employer contributions', 'company contributions', 'employer benefits', 'company benefits'],
  reimbursements: ['reimbursements', 'total reimbursements', 'reimbursement'],
  net: ['net pay', 'total net pay', 'net', 'net amount']
}

/**
 * Reads a payroll journal or payroll summary exported from Gusto as CSV, one
 * line per person per payday. Columns are found by their headings, so a custom
 * report works as long as it has gross pay, net pay and the taxes. When the
 * report lists each tax separately instead of totals, taxes with "employer" or
 * "company" in the heading are the firm's share and the rest are the
 * employee's. Total lines are skipped. Lines are grouped into one run per payday.
 */
export function parseGustoPayroll(text: string): ParsedPayrollFile {
  const table = parseCsv(text)
  // Reports can open with a title and a date range before the headings.
  const headerAt = table.findIndex((r) => {
    const h = r.map(norm)
    return firstOf(h, NAMES.gross) >= 0 && firstOf(h, NAMES.net) >= 0
  })
  if (headerAt < 0) throw new Error('This file has no columns for gross pay and net pay. In Gusto, open Reports, choose the Payroll journal report, and download it as CSV.')
  const raw = table[headerAt]!
  const h = raw.map(norm)
  const col = {
    name: firstOf(h, NAMES.name),
    first: firstOf(h, NAMES.first),
    last: firstOf(h, NAMES.last),
    checkDate: firstOf(h, NAMES.checkDate),
    periodStart: firstOf(h, NAMES.periodStart),
    periodEnd: firstOf(h, NAMES.periodEnd),
    period: firstOf(h, NAMES.period),
    gross: firstOf(h, NAMES.gross),
    employeeTaxes: firstOf(h, NAMES.employeeTaxes),
    employerTaxes: firstOf(h, NAMES.employerTaxes),
    deductions: firstOf(h, NAMES.deductions),
    preTax: firstOf(h, NAMES.preTax),
    postTax: firstOf(h, NAMES.postTax),
    contributions: firstOf(h, NAMES.contributions),
    reimbursements: firstOf(h, NAMES.reimbursements),
    net: firstOf(h, NAMES.net)
  }
  if (col.checkDate < 0) throw new Error('This file has no check date or pay date column, so the runs cannot be told apart.')
  if (col.name < 0 && col.first < 0) throw new Error('This file has no column for the employee\'s name.')

  // Separate tax columns, when the report has no totals for them.
  const used = new Set(Object.values(col).filter(i => i >= 0))
  const taxCols = h.map((t, i) => ({ t, i })).filter(c => !used.has(c.i) && /\btax(es)?\b|social security|medicare|fica|futa|suta|unemployment|withholding/.test(c.t) && !/\btotal\b|\btaxable\b|\bwages?\b|\bsubject\b/.test(c.t))
  const erTaxCols = col.employerTaxes >= 0 ? [] : taxCols.filter(c => /employer|company|futa|suta|unemployment/.test(c.t)).map(c => c.i)
  const eeTaxCols = col.employeeTaxes >= 0 ? [] : taxCols.filter(c => !erTaxCols.includes(c.i) && !/employer|company/.test(c.t)).map(c => c.i)
  if (col.employeeTaxes < 0 && !eeTaxCols.length) throw new Error('This file has no column for employee taxes.')
  if (col.employerTaxes < 0 && !erTaxCols.length) throw new Error('This file has no column for employer taxes.')

  const columns: Record<string, string> = {}
  const label = (key: string, i: number | number[]) => {
    const list = Array.isArray(i) ? i : [i]
    if (list.length && list.every(x => x >= 0)) columns[key] = list.map(x => raw[x]!.trim()).join(' + ')
  }
  label('Name', col.name >= 0 ? col.name : [col.first, col.last].filter(i => i >= 0))
  label('Check date', col.checkDate)
  label('Gross pay', col.gross)
  label('Employee taxes', col.employeeTaxes >= 0 ? col.employeeTaxes : eeTaxCols)
  label('Employer taxes', col.employerTaxes >= 0 ? col.employerTaxes : erTaxCols)
  if (col.deductions >= 0) label('Deductions', col.deductions)
  else if (col.preTax >= 0 || col.postTax >= 0) label('Deductions', [col.preTax, col.postTax].filter(i => i >= 0))
  if (col.contributions >= 0) label('Employer contributions', col.contributions)
  if (col.reimbursements >= 0) label('Reimbursements', col.reimbursements)
  label('Net pay', col.net)

  const skipped: { line: number, reason: string }[] = []
  const runs = new Map<string, ParsedPayrollRun>()
  const cell = (r: string[], i: number) => i >= 0 ? (r[i] ?? '').trim() : ''
  const money = (r: string[], i: number | number[]) => {
    const list = Array.isArray(i) ? i : [i]
    let n = 0
    for (const x of list) {
      if (x < 0) continue
      const v = cell(r, x)
      if (!v || v === '-') continue
      const c = parseAmount(v)
      if (c === null) throw new Error(`"${v}" is not an amount`)
      n += Math.abs(c)
    }
    return n
  }
  for (let li = headerAt + 1; li < table.length; li++) {
    const r = table[li]!
    const name = col.name >= 0 ? cell(r, col.name) : [cell(r, col.first), cell(r, col.last)].filter(Boolean).join(' ')
    if (!name || /^(grand )?totals?\b/i.test(name) || /^total/i.test(cell(r, 0))) continue
    const checkDate = parseDate(cell(r, col.checkDate))
    if (!checkDate) {
      skipped.push({ line: li + 1, reason: `No check date on the line for ${name}` })
      continue
    }
    let periodStart = parseDate(cell(r, col.periodStart))
    let periodEnd = parseDate(cell(r, col.periodEnd))
    if (!periodStart && col.period >= 0) {
      const [a, b] = cell(r, col.period).split(/\s+(?:-|–|to)\s+/)
      periodStart = a ? parseDate(a) : null
      periodEnd = b ? parseDate(b) : null
    }
    try {
      const row = {
        name,
        grossCents: money(r, col.gross),
        employeeTaxesCents: money(r, col.employeeTaxes >= 0 ? col.employeeTaxes : eeTaxCols),
        deductionsCents: col.deductions >= 0 ? money(r, col.deductions) : money(r, [col.preTax, col.postTax]),
        reimbursementsCents: money(r, col.reimbursements),
        netPayCents: money(r, col.net),
        employerTaxesCents: money(r, col.employerTaxes >= 0 ? col.employerTaxes : erTaxCols),
        employerContributionsCents: money(r, col.contributions)
      }
      if (!row.grossCents && !row.netPayCents && !row.reimbursementsCents) continue
      // When the report has no deductions column, whatever is left between gross and net was deducted.
      if (col.deductions < 0 && col.preTax < 0 && col.postTax < 0) row.deductionsCents = Math.max(0, row.grossCents - row.employeeTaxesCents + row.reimbursementsCents - row.netPayCents)
      const run = runs.get(checkDate) ?? { checkDate, periodStart, periodEnd, employees: [] }
      run.periodStart ??= periodStart
      run.periodEnd ??= periodEnd
      // The same person twice on one payday (a bonus line, say) is added together.
      const same = run.employees.find(e => e.name.toLowerCase() === name.toLowerCase())
      if (same) for (const k of KEYS) same[k] += row[k]
      else run.employees.push(row)
      runs.set(checkDate, run)
    }
    catch (e: any) {
      skipped.push({ line: li + 1, reason: e.message })
    }
  }
  return { runs: [...runs.values()].sort((a, b) => a.checkDate.localeCompare(b.checkDate)), columns, skipped }
}

/** Where a run stands with the bank: how many of its withdrawals have been found there. */
export function payrollBankState(r: { status: string, withdrawals: number, matched: number }) {
  if (r.status === 'void') return { label: 'Void', color: 'neutral' as const }
  if (r.matched >= r.withdrawals) return { label: 'Matched to bank', color: 'success' as const }
  if (r.matched > 0) return { label: `${r.matched} of ${r.withdrawals} matched`, color: 'warning' as const }
  return { label: 'Not yet in the bank', color: 'warning' as const }
}
