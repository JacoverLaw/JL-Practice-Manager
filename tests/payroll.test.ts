/** Payroll from Gusto: reading the report, entering a run in the books, and finding its withdrawals in the bank feed. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bankTransactions, journalEntries, ledgerAccounts, payrollRuns, users } from '../server/db/schema'
import { accountTotals } from '../server/utils/accounting'
import { candidatesFor, importBankFile, listBankTransactions, matchToBooks, undoTxn } from '../server/utils/bank'
import { listPayrollRuns, loadPayrollRun, matchRunToBank, postPayrollRun, previewGustoFile, voidPayrollRun } from '../server/utils/payroll'
import { putSetting } from '../server/utils/settings'
import { PayrollRunInput, defaultWithdrawals, parseGustoPayroll, payrollPlan, payrollTotals } from '../shared/payroll'

// A payroll journal with totals, the way Gusto's report reads, with a title above the headings and a totals line below.
const JOURNAL = `Payroll Journal Report
Jacover Law LLC,12/01/2026 - 12/31/2026

Employee,Check Date,Pay Period Start,Pay Period End,Gross Earnings,Employee Taxes,Employee Deductions,Reimbursements,Net Pay,Employer Taxes,Employer Contributions
"Jacover, Aric",12/30/2026,12/01/2026,12/31/2026,"$8,000.00",$1500.00,"$6,367.30",$0.00,$132.70,$612.00,$0.00
Totals,,,,"$8,000.00",$1500.00,"$6,367.30",$0.00,$132.70,$612.00,$0.00
`

// The same kind of report listing each tax on its own, with no totals and no deductions column.
const ITEMIZED = `Employee First Name,Employee Last Name,Pay Date,Pay Period,Gross Pay,Federal Income Tax,Social Security,Medicare,IL Withholding,Employer Social Security,Employer Medicare,FUTA,IL SUTA,Net Pay
Aric,Jacover,01/29/2027,01/01/2027 - 01/31/2027,5000.00,600.00,310.00,72.50,247.50,310.00,72.50,42.00,0.00,1770.00
Dana,Reyes,01/29/2027,01/01/2027 - 01/31/2027,2000.00,100.00,124.00,29.00,99.00,124.00,29.00,12.00,54.00,1648.00
`

describe('reading a Gusto report', () => {
  it('reads a payroll journal with totals, skipping the title and the totals line', () => {
    const f = parseGustoPayroll(JOURNAL)
    expect(f.runs).toHaveLength(1)
    expect(f.runs[0]).toMatchObject({ checkDate: '2026-12-30', periodStart: '2026-12-01', periodEnd: '2026-12-31' })
    expect(f.runs[0]!.employees).toEqual([{
      name: 'Jacover, Aric', grossCents: 800000, employeeTaxesCents: 150000, deductionsCents: 636730, reimbursementsCents: 0,
      netPayCents: 13270, employerTaxesCents: 61200, employerContributionsCents: 0
    }])
    expect(f.columns['Employee taxes']).toBe('Employee Taxes')
  })
  it('adds up taxes listed one by one, telling the employer\'s share apart', () => {
    const f = parseGustoPayroll(ITEMIZED)
    const [aric, dana] = f.runs[0]!.employees
    expect(f.runs[0]).toMatchObject({ checkDate: '2027-01-29', periodStart: '2027-01-01', periodEnd: '2027-01-31' })
    expect(aric).toMatchObject({ name: 'Aric Jacover', grossCents: 500000, employeeTaxesCents: 123000, employerTaxesCents: 42450, deductionsCents: 200000, netPayCents: 177000 })
    expect(dana).toMatchObject({ employeeTaxesCents: 35200, employerTaxesCents: 21900, deductionsCents: 0, netPayCents: 164800 })
    expect(f.columns['Employer taxes']).toBe('Employer Social Security + Employer Medicare + FUTA + IL SUTA')
  })
  it('says what is missing from a file that is not a payroll report', () => {
    expect(() => parseGustoPayroll('Posting Date,Description,Amount\n12/01/2026,COFFEE,-4.00\n')).toThrow(/gross pay and net pay/)
  })
  it('works out the entry: the firm\'s cost, what Gusto withdraws and what stays owed', () => {
    const employees = parseGustoPayroll(JOURNAL).runs[0]!.employees.map(e => ({ ...e, wageAccountId: 'x' }))
    const t = payrollTotals(employees)
    expect(defaultWithdrawals(t)).toEqual([{ label: 'Net pay', amountCents: 13270 }, { label: 'Taxes', amountCents: 211200 }])
    const plan = payrollPlan({ employees, withdrawals: defaultWithdrawals(t), reimbursementAccountId: null })
    expect(plan).toMatchObject({ costCents: 861200, withdrawnCents: 224470, liabilityCents: 636730, errors: [] })
    const off = payrollPlan({ employees: [{ ...employees[0]!, netPayCents: 13000 }], withdrawals: [{ label: 'All', amountCents: 999999 }], reimbursementAccountId: null })
    expect(off.errors).toHaveLength(2)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('payroll runs', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let checking: string
  const acct: Record<string, string> = {}
  const balance = async (code: string) => (await accountTotals(db)).find(a => a.code === code)!.balanceCents
  const bring = (text: string) => db.transaction(tx => importBankFile(tx, checking, { fileName: 'a.csv', text, flip: false, preview: false }, userId))
  const post = (input: Partial<PayrollRunInput> & Pick<PayrollRunInput, 'employees' | 'withdrawals'>) =>
    db.transaction(tx => postPayrollRun(tx, PayrollRunInput.parse({ checkDate: '2026-12-30', debitDate: '2026-12-24', bankAccountId: checking, provider: 'gusto', ...input }), userId))

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    for (const a of await db.select().from(ledgerAccounts)) acct[a.code] = a.id
    checking = (await db.select().from(bankAccounts).where(eq(bankAccounts.kind, 'checking')))[0]!.id
  })
  afterAll(async () => {
    await db?.$client.end()
  })

  it('gives the payroll accounts their roles', async () => {
    const keys = await db.select({ code: ledgerAccounts.code, key: ledgerAccounts.systemKey }).from(ledgerAccounts).where(sql`${ledgerAccounts.code} in ('2200', '6460', '6470', '6490')`)
    expect(Object.fromEntries(keys.map(k => [k.code, k.key]))).toEqual({ 2200: 'payroll_liabilities', 6460: 'officer_salary', 6470: 'payroll_taxes', 6490: 'employee_benefits' })
  })

  it('previews a report: officer salary first time, and the withdrawal day from the bank feed', async () => {
    await bring('Posting Date,Description,Amount\n12/24/2026,GUSTO DES:NET 123456 ID:9ABC,-132.70\n12/24/2026,GUSTO DES:TAX 123456 ID:9ABC,-2112.00\n12/26/2026,COFFEE,-4.00\n')
    const p = await previewGustoFile(db, JOURNAL)
    expect(p.runs[0]).toMatchObject({ checkDate: '2026-12-30', debitDate: '2026-12-24', bankLinesFound: 2, alreadyPosted: false, bankAccountId: checking })
    expect(p.runs[0]!.employees[0]!.wageAccountId).toBe(acct['6460'])
  })

  it('posts the run in one entry and matches both Gusto withdrawals', async () => {
    const p = await previewGustoFile(db, JOURNAL)
    const r = p.runs[0]!
    const { run, matched } = await post({ employees: r.employees.map(e => ({ ...e, wageAccountId: e.wageAccountId! })), withdrawals: r.withdrawals })
    expect(matched).toBe(2)
    expect(await balance('6460')).toBe(800000)
    expect(await balance('6470')).toBe(61200)
    expect(await balance('2200')).toBe(636730)
    expect(await balance('1000')).toBe(-224470)
    const [entry] = await db.select().from(journalEntries).where(eq(journalEntries.id, run.journalEntryId))
    expect(entry).toMatchObject({ date: '2026-12-24', source: 'payroll' })
    const left = await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })
    expect(left.map(l => l.description)).toEqual(['COFFEE'])
    const loaded = await loadPayrollRun(db, run.id)
    expect(loaded.withdrawals.map(w => w.bank?.description)).toEqual(['GUSTO DES:NET 123456 ID:9ABC', 'GUSTO DES:TAX 123456 ID:9ABC'])
    const list = await listPayrollRuns(db, 2026)
    expect(list.rows[0]).toMatchObject({ matched: 2, people: 1 })
    expect(list.totals).toMatchObject({ runs: 1, grossCents: 800000, liabilityCents: 636730 })
  })

  it('refuses the same run twice', async () => {
    const r = (await previewGustoFile(db, JOURNAL)).runs[0]!
    expect(r.alreadyPosted).toBe(true)
    await expect(post({ employees: r.employees.map(e => ({ ...e, wageAccountId: e.wageAccountId! })), withdrawals: r.withdrawals })).rejects.toThrow(/already in the books/)
  })

  it('refuses withdrawals larger than the run, and accounts that are not expenses', async () => {
    const e = { name: 'X', wageAccountId: acct['6465']!, grossCents: 1000, employeeTaxesCents: 100, deductionsCents: 0, reimbursementsCents: 0, netPayCents: 900, employerTaxesCents: 80, employerContributionsCents: 0 }
    await expect(post({ checkDate: '2026-12-15', debitDate: '2026-12-13', employees: [e], withdrawals: [{ label: 'All', amountCents: 2000 }] })).rejects.toThrow(/more than the run costs/)
    await expect(post({ checkDate: '2026-12-15', debitDate: '2026-12-13', employees: [{ ...e, wageAccountId: acct['2200']! }], withdrawals: [{ label: 'Net pay', amountCents: 900 }] })).rejects.toThrow(/not an expense/)
  })

  it('a run brought in before the bank file is matched later, and one withdrawal for the whole run is matched in one go', async () => {
    const parsed = parseGustoPayroll(ITEMIZED).runs[0]!
    const employees = parsed.employees.map((e, i) => ({ ...e, wageAccountId: i === 0 ? acct['6460']! : acct['6465']! }))
    const withdrawals = defaultWithdrawals(payrollTotals(employees))
    const { run, matched } = await post({ checkDate: '2027-01-29', debitDate: '2027-01-27', employees, withdrawals })
    expect(matched).toBe(0)
    expect(await balance('6465')).toBe(200000)
    const total = withdrawals.reduce((n, w) => n + w.amountCents, 0)
    await bring(`Posting Date,Description,Amount\n01/27/2027,GUSTO DES:PAYROLL,-${(total / 100).toFixed(2)}\n`)
    // On the Bank tab, the two lines of the run are offered together.
    const [line] = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })).filter(l => l.description.includes('PAYROLL'))
    const first = line!.candidates.find(c => c.exact)!
    expect(first.together).toHaveLength(2)
    expect(await db.transaction(tx => matchRunToBank(tx, run.id))).toBe(1)
    const [after] = await db.select().from(bankTransactions).where(eq(bankTransactions.id, line!.id))
    expect(after!.status).toBe('matched')
  })

  it('voiding a run reverses it on its own date and puts its bank lines back for review', async () => {
    const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.checkDate, '2026-12-30'))
    const { released } = await db.transaction(tx => voidPayrollRun(tx, run!.id, 'Entered the wrong month', userId))
    expect(released).toBe(2)
    expect(await balance('6460')).toBe(500000)
    expect(await balance('2200')).toBe(200000)
    const back = await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })
    expect(back.map(l => l.description).sort()).toEqual(['COFFEE', 'GUSTO DES:NET 123456 ID:9ABC', 'GUSTO DES:TAX 123456 ID:9ABC'])
    await expect(db.transaction(tx => voidPayrollRun(tx, run!.id, 'again', userId))).rejects.toThrow(/already void/)
  })

  it('a bank line matched to a run can be undone on the Bank tab like any match', async () => {
    const [line] = await db.select().from(bankTransactions).where(sql`${bankTransactions.description} = 'GUSTO DES:PAYROLL'`)
    await db.transaction(tx => undoTxn(tx, line!.id, userId))
    const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.checkDate, '2027-01-29'))
    expect((await loadPayrollRun(db, run!.id)).withdrawals.every(w => !w.bank)).toBe(true)
    // Matching by hand still works.
    const fresh = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })).find(l => l.id === line!.id)!
    await db.transaction(tx => matchToBooks(tx, line!.id, fresh.candidates.find(c => c.exact)!.together!))
  })

  it('respects closed books', async () => {
    await putSetting(db, 'books', { lockedThrough: '2026-12-31' })
    const e = { name: 'X', wageAccountId: acct['6465']!, grossCents: 1000, employeeTaxesCents: 100, deductionsCents: 0, reimbursementsCents: 0, netPayCents: 900, employerTaxesCents: 80, employerContributionsCents: 0 }
    await expect(post({ checkDate: '2026-11-30', debitDate: '2026-11-25', employees: [e], withdrawals: [{ label: 'Net pay', amountCents: 900 }] })).rejects.toThrow(/closed/)
    await putSetting(db, 'books', { lockedThrough: null })
  })

  it('a combined line is only offered together when nothing matches it alone', () => {
    const lines = [
      { lineId: 'a', entryId: 'e', date: '2027-01-27', memo: 'Payroll', source: 'payroll', amountCents: 300, in: false },
      { lineId: 'b', entryId: 'e', date: '2027-01-27', memo: 'Payroll', source: 'payroll', amountCents: 700, in: false }
    ]
    expect(candidatesFor({ postedOn: '2027-01-27', amountCents: -1000 }, lines)[0]).toMatchObject({ exact: true, together: ['a', 'b'] })
    expect(candidatesFor({ postedOn: '2027-01-27', amountCents: -700 }, lines)[0]).toMatchObject({ lineId: 'b', exact: true, together: null })
  })
})
