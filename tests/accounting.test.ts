/** The books: chart of accounts, hand-made entries, payment splitting and the reports, against a real Postgres database. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, expenses, invoices, journalLines, ledgerAccounts, matterStatuses, matters, payments, timeEntries, users } from '../server/db/schema'
import { createDraft, issueInvoice, recalcInvoice } from '../server/utils/billing'
import { accountRegister, accountTotals, balanceSheet, createAccount, listEntries, postManualEntry, profitAndLoss, reverseManualEntry, trialBalance, updateAccount } from '../server/utils/accounting'
import { payInvoiceFromTrust, postPaymentEntry, recordTrust, removePayment } from '../server/utils/trust'
import { JournalEntryInput, csvMoney, periodRange, toCsv } from '../shared/accounting'
import { clientCostAccount, splitPayment } from '../shared/billing'

describe('accounting arithmetic', () => {
  it('repays costs before counting fees', () => {
    expect(splitPayment(50000, 60000, 0)).toMatchObject({ costCents: 50000, feeCents: 0 })
    expect(splitPayment(50000, 60000, 50000)).toMatchObject({ costCents: 10000, feeCents: 40000 })
    expect(splitPayment(50000, 60000, 60000)).toMatchObject({ costCents: 0, feeCents: 50000 })
    expect(splitPayment(50000, 0, 0)).toMatchObject({ costCents: 0, feeCents: 50000 })
    // Costs can never be over-repaid, even if the record of earlier payments is off.
    expect(splitPayment(50000, 60000, 99999)).toMatchObject({ costCents: 0, feeCents: 50000 })
  })
  it('repays what the firm advanced before overhead passed on', () => {
    // 600.00 of costs, 450.00 of it advanced for the client and 150.00 of it overhead.
    expect(splitPayment(50000, 60000, 0, 45000)).toEqual({ costCents: 50000, feeCents: 0, advanceCents: 45000, passedOnCents: 5000 })
    expect(splitPayment(50000, 60000, 50000, 45000)).toEqual({ costCents: 10000, feeCents: 40000, advanceCents: 0, passedOnCents: 10000 })
    expect(splitPayment(20000, 60000, 30000, 45000)).toEqual({ costCents: 20000, feeCents: 0, advanceCents: 15000, passedOnCents: 5000 })
    expect(clientCostAccount({ kind: 'hard', billable: true })).toBe('client_costs_advanced')
    expect(clientCostAccount({ kind: 'soft', billable: true })).toBe('client_costs_paid')
    expect(clientCostAccount({ kind: 'hard', billable: false })).toBe('client_costs_paid')
  })
  it('names the ends of each period', () => {
    expect(periodRange('this_year', '2026-12-01')).toEqual({ from: '2026-01-01', to: '2026-12-31' })
    expect(periodRange('last_year', '2026-12-01')).toEqual({ from: '2025-01-01', to: '2025-12-31' })
    expect(periodRange('this_quarter', '2026-12-01')).toEqual({ from: '2026-10-01', to: '2026-12-31' })
    expect(periodRange('this_month', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
    expect(periodRange('last_month', '2027-01-15')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(periodRange('all', '2026-12-01')).toEqual({ to: '2026-12-01' })
  })
  it('writes CSV a spreadsheet reads safely', () => {
    expect(toCsv([['a', 'b,c', 'say "hi"'], [1, null, '=SUM(A1)']])).toBe('a,"b,c","say ""hi"""\r\n1,,\'=SUM(A1)\r\n')
    expect(toCsv([['Net income', csvMoney(-253000)], ['-cmd', '-1+2']])).toBe('Net income,-2530.00\r\n\'-cmd,\'-1+2\r\n')
    expect(csvMoney(123456)).toBe('1234.56')
    expect(csvMoney(-5)).toBe('-0.05')
  })
  it('refuses a lopsided or two-sided entry before it reaches the database', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const line = (debitCents: number, creditCents: number) => ({ accountId: id, debitCents, creditCents })
    expect(JournalEntryInput.safeParse({ date: '2026-12-01', memo: 'x', lines: [line(500, 0), line(0, 400)] }).success).toBe(false)
    expect(JournalEntryInput.safeParse({ date: '2026-12-01', memo: 'x', lines: [line(500, 500), line(0, 0)] }).success).toBe(false)
    expect(JournalEntryInput.safeParse({ date: '2026-12-01', memo: 'x', lines: [line(500, 0)] }).success).toBe(false)
    expect(JournalEntryInput.safeParse({ date: '2026-12-01', memo: 'x', lines: [line(500, 0), line(0, 500)] }).success).toBe(true)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('the books', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let matterId: string
  let invoiceId: string
  const acct: Record<string, string> = {}
  const entry = (date: string, memo: string, lines: [string, number, number][]) =>
    db.transaction(tx => postManualEntry(tx, { date, memo, lines: lines.map(([code, debitCents, creditCents]) => ({ accountId: acct[code]!, debitCents, creditCents })) }, userId))
  const bal = async (code: string, range = {}) => (await accountTotals(db, range)).find(a => a.code === code)!.balanceCents

  beforeAll(async () => {
    // Reversals are dated today, and these entries are all in 2026.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T18:00:00Z') })
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    for (const a of await db.select().from(ledgerAccounts)) acct[a.code] = a.id
    const [client] = await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon', companyName: 'Halcyon' }).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [matter] = await db.insert(matters).values({ clientId: client!.id, statusId: status!.id, openedOn: '2026-10-01', number: '1', title: 'Opposition', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    matterId = matter!.id
    await db.insert(timeEntries).values({ matterId, userId, rateCents: 40000, workedOn: '2026-11-03', minutes: 60, description: 'Draft' })
    await db.insert(expenses).values({ matterId, userId, incurredOn: '2026-11-04', amountCents: 60000, description: 'TTAB filing fee' })
    invoiceId = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId }, userId)
      return (await issueInvoice(tx, draft.id, '2026-11-10')).id
    })
  })
  afterAll(async () => {
    vi.useRealTimers()
    await db.$client.end()
  })

  it('starts with a law firm\'s chart of accounts', async () => {
    const all = await accountTotals(db)
    expect(all.length).toBeGreaterThanOrEqual(25)
    expect(all.find(a => a.systemKey === 'fee_income')!.name).toBe('Legal fees')
    expect(all.find(a => a.systemKey === 'reimbursed_costs')!.type).toBe('income')
    expect(all.every(a => a.balanceCents === 0)).toBe(true)
  })

  it('adds, renames and archives accounts within the rules', async () => {
    const row = await db.transaction(tx => createAccount(tx, { code: '6850', name: 'Parking', type: 'expense' }))
    acct['6850'] = row.id
    await expect(db.transaction(tx => createAccount(tx, { code: '6850', name: 'Again', type: 'expense' }))).rejects.toThrow(/already in use/)
    await expect(db.transaction(tx => updateAccount(tx, row.id, { code: '6000' }))).rejects.toThrow(/already in use/)
    expect((await db.transaction(tx => updateAccount(tx, row.id, { name: 'Parking and tolls' }))).after.name).toBe('Parking and tolls')
    await expect(db.transaction(tx => updateAccount(tx, acct['1000']!, { archived: true }))).rejects.toThrow(/by itself/)

    await entry('2026-11-05', 'Garage', [['6850', 2500, 0], ['1000', 0, 2500]])
    await expect(db.transaction(tx => updateAccount(tx, row.id, { archived: true }))).rejects.toThrow(/still has a balance/)
    // The database's own rules: no retyping an account with entries, no deleting one in use.
    await expect(db.update(ledgerAccounts).set({ type: 'asset' }).where(eq(ledgerAccounts.id, row.id))).rejects.toThrow()
    await expect(db.delete(ledgerAccounts).where(eq(ledgerAccounts.id, row.id))).rejects.toThrow()
    await expect(db.delete(ledgerAccounts).where(eq(ledgerAccounts.id, acct['4000']!))).rejects.toThrow()
  })

  it('keeps hand-made entries away from trust and from archived accounts', async () => {
    await expect(entry('2026-11-05', 'Sneaky', [['1050', 5000, 0], ['4000', 0, 5000]])).rejects.toThrow(/only through the Trust screens/)
    await expect(entry('2026-11-05', 'Sneaky', [['1000', 5000, 0], ['2100', 0, 5000]])).rejects.toThrow(/only through the Trust screens/)
    await expect(entry('2999-01-01', 'Later', [['1000', 5000, 0], ['4900', 0, 5000]])).rejects.toThrow(/future/)
    const spare = await db.transaction(tx => createAccount(tx, { code: '6810', name: 'Unused', type: 'expense' }))
    acct['6810'] = spare.id
    await db.transaction(tx => updateAccount(tx, spare.id, { archived: true }))
    await expect(entry('2026-11-05', 'x', [['6810', 100, 0], ['1000', 0, 100]])).rejects.toThrow(/archived/)
  })

  it('reverses a hand-made entry once, and only a hand-made one', async () => {
    const id = await entry('2026-11-06', 'Wrong account', [['6400', 4000, 0], ['1000', 0, 4000]])
    expect(await bal('6400')).toBe(4000)
    const undo = await db.transaction(tx => reverseManualEntry(tx, id, 'Should be software', userId))
    expect(await bal('6400')).toBe(0)
    await expect(db.transaction(tx => reverseManualEntry(tx, id, 'again', userId))).rejects.toThrow(/already been reversed/)
    await expect(db.transaction(tx => reverseManualEntry(tx, undo, 'undo', userId))).rejects.toThrow(/cannot itself/)
    const listed = await listEntries(db)
    expect(listed.find(e => e.id === id)!.reversedById).toBe(undo)
    expect(listed.find(e => e.id === undo)!.reversesId).toBe(id)

    const dep = await db.transaction(tx => recordTrust(tx, { matterId, kind: 'deposit', date: '2026-11-07', amountCents: 30000, party: 'Halcyon', method: 'check', memo: 'Advance' }, userId))
    await expect(db.transaction(tx => reverseManualEntry(tx, dep.journalEntryId, 'no', userId))).rejects.toThrow(/came from Trust/)
  })

  const pay = (amountCents: number, receivedOn: string) => db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId))
    const journalEntryId = await postPaymentEntry(tx, { invoiceId, date: receivedOn, amountCents, label: 'invoice 1001', matterId: inv!.matterId, clientId: inv!.clientId }, userId)
    const [p] = await tx.insert(payments).values({ invoiceId, receivedOn, amountCents, method: 'check', journalEntryId }).returning()
    await recalcInvoice(tx, invoiceId)
    return p!.id
  })

  // Repaid costs pay down 1300 Client costs advanced, so the amount repaid is that account's credit balance.
  const repaid = async () => -(await bal('1300'))

  it('splits client payments into costs advanced first, then fees', async () => {
    // The invoice is 400.00 of time and 600.00 of costs.
    const first = await pay(50000, '2026-11-15')
    expect([await repaid(), await bal('4000')]).toEqual([50000, 0])
    // Second payment comes from trust: the last 100.00 of costs, then 200.00 of fees.
    await db.transaction(async (tx) => {
      await payInvoiceFromTrust(tx, invoiceId, { receivedOn: '2026-11-20', amountCents: 30000 }, userId)
      await recalcInvoice(tx, invoiceId)
    })
    expect([await repaid(), await bal('4000')]).toEqual([60000, 20000])

    // Taking the first payment back leaves 100.00 of costs repaid, so the next payment repays 500.00 more.
    await db.transaction(tx => removePayment(tx, first, userId))
    expect([await repaid(), await bal('4000')]).toEqual([10000, 20000])
    await pay(70000, '2026-11-25')
    expect([await repaid(), await bal('4000')]).toEqual([60000, 40000])
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, invoiceId))
    expect(inv!.status).toBe('paid')
  })

  it('treats an amount paid in Clio as having gone to costs first', async () => {
    await db.insert(timeEntries).values({ matterId, userId, rateCents: 40000, workedOn: '2026-11-26', minutes: 30, description: 'Call' })
    await db.insert(expenses).values({ matterId, userId, incurredOn: '2026-11-26', amountCents: 10000, description: 'Courier' })
    const second = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId }, userId)
      return (await issueInvoice(tx, draft.id, '2026-11-27')).id
    })
    const before = [await repaid(), await bal('4000')]
    await db.transaction(async (tx) => {
      await tx.insert(payments).values({ invoiceId: second, receivedOn: '2026-11-28', amountCents: 8000, method: 'other', fromClio: true })
      const [inv] = await tx.select().from(invoices).where(eq(invoices.id, second))
      const journalEntryId = await postPaymentEntry(tx, { invoiceId: second, date: '2026-11-29', amountCents: 22000, label: 'invoice 1002', matterId: inv!.matterId, clientId: inv!.clientId }, userId)
      await tx.insert(payments).values({ invoiceId: second, receivedOn: '2026-11-29', amountCents: 22000, method: 'check', journalEntryId })
    })
    // 100.00 of costs, 80.00 already covered in Clio, so 20.00 to costs and 200.00 to fees.
    expect([await repaid() - before[0]!, await bal('4000') - before[1]!]).toEqual([2000, 20000])
  })

  it('reports profit and loss for a period', async () => {
    await entry('2025-12-20', 'Last year software', [['6550', 9000, 0], ['2000', 0, 9000]])
    await entry('2026-11-30', 'Malpractice premium', [['6250', 120000, 0], ['1000', 0, 120000]])
    const year = await profitAndLoss(db, { from: '2026-01-01', to: '2026-12-31' })
    expect(year.income.map(a => [a.code, a.balanceCents])).toEqual([['4000', 60000]])
    expect(year.expenses.map(a => [a.code, a.balanceCents])).toEqual([['6250', 120000], ['6850', 2500]])
    expect(year).toMatchObject({ incomeCents: 60000, expenseCents: 122500, netCents: -62500 })
    const last = await profitAndLoss(db, { from: '2025-01-01', to: '2025-12-31' })
    expect(last).toMatchObject({ incomeCents: 0, expenseCents: 9000, netCents: -9000 })
    expect((await profitAndLoss(db, { to: '2026-12-31' })).netCents).toBe(-71500)
  })

  it('the balance sheet balances and separates this year\'s earnings from earlier years', async () => {
    await entry('2026-01-01', 'Opening balance', [['1000', 500000, 0], ['3900', 0, 500000]])
    await entry('2026-06-30', 'Owner draw', [['3200', 100000, 0], ['1000', 0, 100000]])
    const sheet = await balanceSheet(db, '2026-12-31')
    expect(sheet.balances).toBe(true)
    expect(sheet.assetCents).toBe(sheet.liabilityCents + sheet.equityCents)
    expect(sheet.priorEarningsCents).toBe(-9000)
    expect(sheet.currentEarningsCents).toBe(-62500)
    expect(sheet.liabilities.map(a => [a.code, a.balanceCents])).toEqual([['2000', 9000]])
    expect(sheet.equity.find(a => a.code === '3200')!.balanceCents).toBe(-100000)
    // Trust money in equals trust money owed, so it nets out of equity.
    expect(sheet.assets.find(a => a.code === '1050')?.balanceCents ?? 0).toBe(sheet.liabilities.find(a => a.code === '2100')?.balanceCents ?? 0)
    // A year earlier only the card charge existed.
    const earlier = await balanceSheet(db, '2025-12-31')
    expect(earlier).toMatchObject({ balances: true, assetCents: 0, liabilityCents: 9000, currentEarningsCents: -9000, priorEarningsCents: 0 })
  })

  it('the trial balance totals agree', async () => {
    const tb = await trialBalance(db, '2026-12-31')
    expect(tb.balances).toBe(true)
    expect(tb.debitCents).toBeGreaterThan(0)
    expect(tb.rows.find(r => r.code === '3200')).toMatchObject({ debitCents: 100000, creditCents: 0 })
    const [raw] = await db.select({ d: sql<number>`sum(${journalLines.debitCents})::bigint`.mapWith(Number), c: sql<number>`sum(${journalLines.creditCents})::bigint`.mapWith(Number) }).from(journalLines)
    expect(raw!.d).toBe(raw!.c)
  })

  it('an account register runs from an opening balance to a closing one', async () => {
    const all = await accountRegister(db, acct['1000']!)
    expect(all.openingCents).toBe(0)
    expect(all.closingCents).toBe(await bal('1000'))
    expect(all.lines[0]).toMatchObject({ memo: 'Opening balance', debitCents: 500000, balanceCents: 500000, against: 'Opening balances' })
    const december = await accountRegister(db, acct['1000']!, { from: '2026-11-30', to: '2026-12-31' })
    expect(december.openingCents + december.lines.reduce((n, l) => n + l.debitCents - l.creditCents, 0)).toBe(december.closingCents)
    expect(december.closingCents).toBe(all.closingCents)
    expect(december.lines.map(l => l.memo)).toContain('Malpractice premium')
    // A credit-normal account counts credits as increases.
    const card = await accountRegister(db, acct['2000']!)
    expect(card.closingCents).toBe(9000)
  })
})
