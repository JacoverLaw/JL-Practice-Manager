/** A past year's profit and loss from Clio Accounting, for comparisons only. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { historyPl, journalEntries, ledgerAccounts, users } from '../server/db/schema'
import { postEntry } from '../server/utils/ledger'
import { deleteHistory, historyMonths, historyYear, previewHistory, profitAndLossCompared, saveHistory, savedYears } from '../server/utils/historyPl'
import { guessHistoryAccount, historyNameKey, parseHistoryFile, parseMonthHeading } from '../shared/historyPl'

// Laid out the way accounting programs export a monthly profit and loss.
const FILE = [
  'Jacover Law LLC',
  'Profit and Loss',
  'January - March 2026',
  '',
  ',Jan 2026,Feb 2026,Mar 2026,Total',
  'Income,,,,',
  '4000 Client payments received,"$10,000.00","$12,500.50",$9000,"$31,500.50"',
  'Interest income,1.10,0.90,1.00,3.00',
  'Total Income,"10,001.10","12,501.40","9,001.00","31,503.50"',
  'Expenses,,,,',
  'Office expenses,,,,',
  '  Postage and delivery,45.00,0,12.00,57.00',
  '  Office supplies,100,200,(50.00),250.00',
  'Total Office expenses,145.00,200.00,-38.00,307.00',
  'Rent,"1,500.00","1,500.00","1,500.00","4,500.00"',
  'USPTO fees,350.00,,700.00,1050.00',
  'Total Expenses,"1,995.00","1,700.00","2,162.00","5,857.00"',
  'Net Income,"8,006.10","10,801.40","6,839.00","25,646.50"'
].join('\n')

describe('reading a profit and loss file', () => {
  it('knows month headings in their usual spellings', () => {
    expect(parseMonthHeading('Jan 2026')).toEqual({ year: 2026, month: 1 })
    expect(parseMonthHeading('September 2026')).toEqual({ year: 2026, month: 9 })
    expect(parseMonthHeading('Dec-26')).toEqual({ year: 2026, month: 12 })
    expect(parseMonthHeading('2026-03')).toEqual({ year: 2026, month: 3 })
    expect(parseMonthHeading('04/2026')).toEqual({ year: 2026, month: 4 })
    expect(parseMonthHeading('Jan 1 - Jan 31, 2026')).toEqual({ year: 2026, month: 1 })
    expect(parseMonthHeading('Total')).toBeNull()
    expect(parseMonthHeading('Rent')).toBeNull()
  })

  it('reads lines by section, leaves out totals and keeps the file totals to check', () => {
    const f = parseHistoryFile(FILE)
    expect(f.year).toBe(2026)
    expect(f.months).toEqual([1, 2, 3])
    expect(f.lines.map(l => [l.name, l.kind])).toEqual([
      ['4000 Client payments received', 'income'],
      ['Interest income', 'income'],
      ['Postage and delivery', 'expense'],
      ['Office supplies', 'expense'],
      ['Rent', 'expense'],
      ['USPTO fees', 'expense']
    ])
    expect(f.lines[0]!.cents.slice(0, 4)).toEqual([1000000, 1250050, 900000, 0])
    expect(f.lines[3]!.cents.slice(0, 3)).toEqual([10000, 20000, -5000])
    expect(f.lines[5]!.cents.slice(0, 3)).toEqual([35000, 0, 70000])
    expect(f.fileTotals).toEqual({ incomeCents: 3150350, expenseCents: 585700 })
    const sum = (k: string) => f.lines.filter(l => l.kind === k).flatMap(l => l.cents).reduce((a, b) => a + b, 0)
    expect(sum('income')).toBe(3150350)
    expect(sum('expense')).toBe(585700)
  })

  it('says so when there are no month columns', () => {
    expect(() => parseHistoryFile('Account,Total\nRent,100')).toThrow(/month/)
  })

  it('lines names up with accounts by number, then by name', () => {
    expect(historyNameKey('4000 - Client payments received')).toEqual({ code: '4000', name: 'client payments received' })
    expect(historyNameKey('Rent (6500)')).toEqual({ code: '6500', name: 'rent' })
    const accounts = [
      { id: 'a', code: '4000', name: 'Fees', type: 'income' },
      { id: 'b', code: '6500', name: 'Rent', type: 'expense' },
      { id: 'c', code: '4900', name: 'Rent', type: 'income' }
    ]
    expect(guessHistoryAccount({ name: '4000 Client payments received', kind: 'income' }, accounts)).toBe('a')
    expect(guessHistoryAccount({ name: 'Rent', kind: 'expense' }, accounts)).toBe('b')
    expect(guessHistoryAccount({ name: 'USPTO fees', kind: 'expense' }, accounts)).toBeNull()
  })

  it('counts a month when its first day is in the range', () => {
    expect(historyMonths({ from: '2026-01-01', to: '2026-12-31' })).toEqual({ first: '2026-01-01', last: '2026-12-01' })
    expect(historyMonths({ from: '2026-01-15', to: '2026-03-10' })).toEqual({ first: '2026-02-01', last: '2026-03-01' })
    expect(historyMonths({ from: '2026-12-02', to: '2026-12-31' })).toEqual({ first: '2027-01-01', last: '2026-12-01' })
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('saving and comparing', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  const acct = async (code: string) => (await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, code)))[0]!

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('previews with guessed accounts, then saves the year apart from the books', async () => {
    const p = await previewHistory(db, parseHistoryFile(FILE.replace(/2026/g, '2025')))
    expect(p.year).toBe(2025)
    const fees = await acct('4000')
    const rent = await acct('6500')
    const postage = await acct('6420')
    expect(p.lines.find(l => l.name.startsWith('4000'))!.accountId).toBe(fees.id)
    expect(p.lines.find(l => l.name === 'Rent')!.accountId).toBe(rent.id)
    expect(p.lines.find(l => l.name === 'Postage and delivery')!.accountId).toBe(postage.id)
    expect(p.lines.find(l => l.name === 'USPTO fees')!.accountId).toBeNull()
    expect(p.alreadySaved).toBeNull()

    const summary = await db.transaction(tx => saveHistory(tx, { year: 2025, source: 'pl.csv', lines: p.lines.map(l => ({ name: l.name, kind: l.kind, accountId: l.accountId, cents: l.cents })) }, userId))
    expect(summary).toMatchObject({ year: 2025, incomeCents: 3150350, expenseCents: 585700, unmatched: 3, source: 'pl.csv' })
    expect(await db.$count(journalEntries)).toBe(0)
    const year = await historyYear(db, 2025)
    expect(year.find(l => l.name === 'Rent')!.cents.slice(0, 4)).toEqual([150000, 150000, 150000, 0])
  })

  it('refuses a line set to an account of the other kind', async () => {
    const rent = await acct('6500')
    await expect(db.transaction(tx => saveHistory(tx, { year: 2025, source: '', lines: [{ name: 'Fees', kind: 'income', accountId: rent.id, cents: Array(12).fill(1) }] }, userId))).rejects.toThrow(/not an income account/)
    expect((await savedYears(db))[0]).toMatchObject({ year: 2025, incomeCents: 3150350 })
  })

  it('shows a year earlier next to the books, from the books and the saved history', async () => {
    const fees = await acct('4000')
    const rent = await acct('6500')
    const bank = (await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.type, 'asset')))[0]!
    await db.transaction(async (tx) => {
      await postEntry(tx, { date: '2026-02-10', memo: 'Fees', source: 'manual', userId, lines: [{ account: { id: bank.id }, debitCents: 2000000, creditCents: 0 }, { account: { id: fees.id }, debitCents: 0, creditCents: 2000000 }] })
      await postEntry(tx, { date: '2026-02-11', memo: 'Rent', source: 'manual', userId, lines: [{ account: { id: rent.id }, debitCents: 160000, creditCents: 0 }, { account: { id: bank.id }, debitCents: 0, creditCents: 160000 }] })
    })

    const r = await profitAndLossCompared(db, { from: '2026-01-01', to: '2026-03-31' })
    expect(r.prior).toMatchObject({ from: '2025-01-01', to: '2025-03-31', incomeCents: 3150350, expenseCents: 585700, usesHistory: true })
    expect(r.income.find(a => a.id === fees.id)).toMatchObject({ balanceCents: 2000000, priorCents: 3150050 })
    expect(r.expenses.find(a => a.id === rent.id)).toMatchObject({ balanceCents: 160000, priorCents: 450000 })
    expect(r.expenses.find(a => a.name === 'USPTO fees')).toMatchObject({ id: 'clio:USPTO fees', code: '', fromClio: true, balanceCents: 0, priorCents: 105000 })
    expect(r.incomeCents).toBe(2000000)
    expect(r.netCents).toBe(2000000 - 160000)

    // Only February: January and March history are left out.
    const feb = await profitAndLossCompared(db, { from: '2026-02-01', to: '2026-02-28' })
    expect(feb.expenses.find(a => a.id === rent.id)!.priorCents).toBe(150000)
    expect(feb.prior.incomeCents).toBe(1250050 + 90)
  })

  it('replaces a year when it is brought in again, and can remove it', async () => {
    await db.transaction(tx => saveHistory(tx, { year: 2025, source: 'again.csv', lines: [{ name: 'Rent', kind: 'expense', accountId: null, cents: [100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }] }, userId))
    expect(await savedYears(db)).toMatchObject([{ year: 2025, lines: 1, incomeCents: 0, expenseCents: 100, source: 'again.csv' }])
    expect(await db.$count(historyPl)).toBe(1)
    await db.transaction(tx => deleteHistory(tx, 2025))
    expect(await savedYears(db)).toEqual([])
    const r = await profitAndLossCompared(db, { from: '2026-01-01', to: '2026-03-31' })
    expect(r.prior.usesHistory).toBe(false)
  })
})
