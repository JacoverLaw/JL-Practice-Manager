/** Accounts payable: vendor bills, paying them, and finding their payments in the bank feed. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bankTransactions, billPayments, bills, contacts, expenses, journalEntries, payments, ledgerAccounts, matterStatuses, matters, users } from '../server/db/schema'
import { accountTotals } from '../server/utils/accounting'
import { importBankFile, listBankTransactions, matchToBooks, payBillsFromBank, payeeTotals, undoTxn } from '../server/utils/bank'
import { billForExpense, clioCostsToBill, expenseBill, markBillsPaid, payBills, syncBillFromExpense, listBills, loadBill, openBills, payBill, removeBillPayment, saveBill, vendorSummaries, voidBill } from '../server/utils/bills'
import { createDraft, issueInvoice, loadInvoice } from '../server/utils/billing'
import { postPaymentEntry } from '../server/utils/trust'
import { putSetting } from '../server/utils/settings'
import { BillInput, billSetSuggestion, billState, billSuggestions, splitBillPayment, splitByWeight } from '../shared/bills'
import { wiseReference } from '../shared/vendorPayments'

describe('bill arithmetic', () => {
  it('pays lines off in order, across several payments', () => {
    expect(splitBillPayment([30000, 5000], 0, 35000)).toEqual([30000, 5000])
    expect(splitBillPayment([30000, 5000], 0, 10000)).toEqual([10000, 0])
    expect(splitBillPayment([30000, 5000], 10000, 22000)).toEqual([20000, 2000])
    expect(splitBillPayment([30000, 5000], 32000, 3000)).toEqual([0, 3000])
  })
  it('suggests bills for the exact amount, a named vendor first', () => {
    const open = [
      { id: 'a', vendorId: 'v1', vendor: 'Dana Reyes Design', number: '7', billedOn: '2026-11-01', dueOn: '2026-12-01', balanceCents: 45000 },
      { id: 'b', vendorId: 'v2', vendor: 'Regus Management Group', number: null, billedOn: '2026-11-02', dueOn: '2026-11-15', balanceCents: 45000 },
      { id: 'c', vendorId: 'v2', vendor: 'Regus Management Group', number: null, billedOn: '2026-11-02', dueOn: null, balanceCents: 99900 }
    ]
    expect(billSuggestions({ amountCents: -45000, description: 'ZELLE TO DANA REYES' }, open).map(b => b.id)).toEqual(['a', 'b'])
    expect(billSuggestions({ amountCents: -45000, description: 'ACH DEBIT' }, open).map(b => b.id)).toEqual(['b', 'a'])
    expect(billSuggestions({ amountCents: 45000, description: 'DEPOSIT' }, open)).toEqual([])
  })
  it('offers a bill in another currency for a payment near its estimate, when the vendor is named or it was marked paid', () => {
    const open = [
      { id: 'jp', vendorId: 'v1', vendor: 'Sugimura & Partners', number: '2026-031838', billedOn: '2026-12-01', dueOn: null, balanceCents: 55000, currency: 'JPY', foreignTotal: '83600.00', paidCents: 0 },
      { id: 'usd', vendorId: 'v2', vendor: 'Sugimura Travel', number: null, billedOn: '2026-12-01', dueOn: null, balanceCents: 55000, currency: 'USD', foreignTotal: null, paidCents: 0 },
      { id: 'eu', vendorId: 'v3', vendor: 'Müller Patentanwälte', number: null, billedOn: '2026-12-01', dueOn: null, balanceCents: 54000, currency: 'EUR', foreignTotal: '470.00', paidCents: 0, markedPaidOn: '2026-12-02' }
    ]
    // 4% over the estimate, vendor named: the yen bill; the dollar bill needs the exact amount; the marked one fits too.
    expect(billSuggestions({ amountCents: -57200, description: 'WIRE TO SUGIMURA' }, open).map(b => b.id)).toEqual(['eu', 'jp'])
    expect(billSuggestions({ amountCents: -57200, description: 'ONLINE WIRE' }, open).map(b => b.id)).toEqual(['eu'])
    expect(billSuggestions({ amountCents: -65000, description: 'WIRE TO SUGIMURA' }, open)).toEqual([])
    expect(billSuggestions({ amountCents: -55000, description: 'WIRE TO SUGIMURA' }, open).map(b => b.id)).toEqual(['jp', 'usd', 'eu'])
    // Once something has been paid on it, its dollars are no longer an estimate.
    expect(billSuggestions({ amountCents: -57200, description: 'WIRE TO SUGIMURA' }, [{ ...open[0]!, paidCents: 100 }])).toEqual([])
  })
  it('divides a fee across bills by amount, cent for cent', () => {
    expect(splitByWeight(4000, [30000, 10000])).toEqual([3000, 1000])
    expect(splitByWeight(100, [1, 1, 1])).toEqual([34, 33, 33])
    expect(splitByWeight(0, [5, 5])).toEqual([0, 0])
    expect(splitByWeight(7, [0, 0])).toEqual([7, 0])
  })
  it('finds several bills that add up to a withdrawal: marked paid together first, then one vendor\'s, named vendor first', () => {
    const b = (id: string, vendorId: string, vendor: string, balanceCents: number, dueOn: string, marked: [string, string] | null = null) =>
      ({ id, vendorId, vendor, number: id, billedOn: '2026-11-01', dueOn, balanceCents, markedPaidOn: marked?.[0] ?? null, markedPaidFrom: marked?.[1] ?? null })
    const open = [
      b('a', 'v1', 'Dana Reyes Design', 10000, '2026-11-10'),
      b('b', 'v1', 'Dana Reyes Design', 20000, '2026-11-20'),
      b('c', 'v1', 'Dana Reyes Design', 5000, '2026-11-05'),
      b('d', 'v2', 'Regus Management Group', 25000, '2026-11-02'),
      b('e', 'v2', 'Regus Management Group', 5000, '2026-11-03'),
      b('f', 'v3', 'Courier Co', 1000, '2026-11-03', ['2026-11-15', 'chk']),
      b('g', 'v4', 'Print Shop', 2000, '2026-11-04', ['2026-11-15', 'chk'])
    ]
    const ids = (r: ReturnType<typeof billSetSuggestion>) => r?.map(x => x.id) ?? null
    // Both vendors have bills adding up to 300.00; the one named in the description wins, oldest due first.
    expect(ids(billSetSuggestion({ amountCents: -30000, description: 'ZELLE TO DANA REYES' }, open))).toEqual(['a', 'b'])
    expect(ids(billSetSuggestion({ amountCents: -30000, description: 'REGUS' }, open))).toEqual(['d', 'e'])
    // Marked paid the same day from this account: those first, whatever the vendors.
    expect(ids(billSetSuggestion({ amountCents: -3000, description: 'CHECK 1042', bankAccountId: 'chk' }, open))).toEqual(['f', 'g'])
    expect(ids(billSetSuggestion({ amountCents: -3000, description: 'CHECK 1042', bankAccountId: 'card' }, open))).toBeNull()
    // One bill alone fits: no set. Nothing adds up: none.
    expect(billSetSuggestion({ amountCents: -25000, description: 'X' }, open)).toBeNull()
    expect(billSetSuggestion({ amountCents: -99999, description: 'X' }, open)).toBeNull()
    expect(billSetSuggestion({ amountCents: 30000, description: 'X' }, open)).toBeNull()
  })
  it('names the invoices in a Wise reference when they fit', () => {
    expect(wiseReference(['HK-77'])).toBe('Inv HK-77')
    expect(wiseReference(['HK-1', 'HK-2'])).toBe('Inv HK-1 HK-2')
    expect(wiseReference(['2026-0001', '2026-0002'])).toBe('2 invoices')
    expect(wiseReference([null])).toBe('Payment')
    expect(wiseReference(['A', null])).toBe('2 invoices')
  })
  it('describes where a bill stands', () => {
    expect(billState({ status: 'open', dueOn: '2026-12-10', paidCents: 0 }, '2026-12-01').label).toBe('Unpaid')
    expect(billState({ status: 'open', dueOn: '2026-12-10', paidCents: 100 }, '2026-12-01').label).toBe('Part paid')
    expect(billState({ status: 'open', dueOn: '2026-11-10', paidCents: 100 }, '2026-12-01').label).toBe('Overdue')
    expect(billState({ status: 'paid', dueOn: '2026-11-10', paidCents: 100 }, '2026-12-01').label).toBe('Paid')
  })
  it('needs a vendor, a date and a line', () => {
    expect(BillInput.safeParse({ vendorId: '00000000-0000-4000-8000-000000000000', billedOn: '2026-11-01', lines: [] }).success).toBe(false)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('bills', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let checking: string
  let card: string
  let trust: string
  let vendor: string
  let landlord: string
  let matter: string
  const acct: Record<string, string> = {}
  const balance = async (code: string) => (await accountTotals(db)).find(a => a.code === code)!.balanceCents
  const save = (id: string | null, input: Partial<BillInput> & Pick<BillInput, 'lines'>) =>
    db.transaction(tx => saveBill(tx, id, BillInput.parse({ vendorId: vendor, billedOn: '2026-11-01', ...input }), userId))
  const pay = (billId: string, amountCents: number, from: string, paidOn = '2026-11-10') =>
    db.transaction(tx => payBill(tx, billId, { paidOn, amountCents, bankAccountId: from, reference: null }, userId))
  const bring = (bankAccountId: string, text: string) =>
    db.transaction(tx => importBankFile(tx, bankAccountId, { fileName: 'a.csv', text, flip: false, preview: false }, userId))
  const line = async (like: string) => (await db.select().from(bankTransactions).where(sql`${bankTransactions.description} ilike ${`%${like}%`}`))[0]!

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    for (const a of await db.select().from(ledgerAccounts)) acct[a.code] = a.id
    const banks = await db.select().from(bankAccounts)
    checking = banks.find(b => b.kind === 'checking')!.id
    card = banks.find(b => b.kind === 'credit_card')!.id
    trust = banks.find(b => b.kind === 'trust')!.id
    const people = await db.insert(contacts).values([
      { type: 'person', displayName: 'Dana Reyes', firstName: 'Dana', lastName: 'Reyes', vendor1099: true },
      { type: 'company', displayName: 'Regus Management Group', companyName: 'Regus Management Group' },
      { type: 'company', displayName: 'Halcyon Robotics, Inc.', companyName: 'Halcyon Robotics, Inc.' }
    ]).returning()
    vendor = people[0]!.id
    landlord = people[1]!.id
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [m] = await db.insert(matters).values({ clientId: people[2]!.id, statusId: status!.id, openedOn: '2026-10-01', number: '0001', title: 'Logo application', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    matter = m!.id
  })
  afterAll(async () => {
    await db?.$client.end()
  })

  it('entering a bill posts nothing, and puts a matter line on the matter as a billable cost', async () => {
    const { bill } = await save(null, { number: 'DR-7', dueOn: '2026-12-01', lines: [
      { accountId: acct['6100']!, description: 'Brand design work', amountCents: 30000, matterId: null },
      { accountId: acct['6750']!, description: 'Logo drawing for filing', amountCents: 5000, matterId: matter }
    ] })
    expect(bill).toMatchObject({ totalCents: 35000, paidCents: 0, status: 'open' })
    expect(await db.select().from(journalEntries)).toHaveLength(0)
    const costs = await db.select().from(expenses).where(eq(expenses.matterId, matter))
    expect(costs).toHaveLength(1)
    expect(costs[0]).toMatchObject({ amountCents: 5000, billable: true, kind: 'hard', vendorId: vendor, incurredOn: '2026-11-01', description: 'Logo drawing for filing' })
    expect((await openBills(db)).map(b => b.balanceCents)).toEqual([35000])
  })

  it('changing an unpaid bill replaces its lines and its matter cost', async () => {
    const [b] = await db.select().from(bills)
    await save(b!.id, { number: 'DR-7', dueOn: '2026-12-01', lines: [
      { accountId: acct['6100']!, description: 'Brand design work', amountCents: 30000, matterId: null },
      { accountId: acct['6750']!, description: 'Logo drawing for filing', amountCents: 6000, matterId: matter }
    ] })
    const costs = await db.select().from(expenses).where(eq(expenses.matterId, matter))
    expect(costs.map(c => c.amountCents)).toEqual([6000])
    expect((await loadBill(db, b!.id)).totalCents).toBe(36000)
  })

  it('refuses accounts a bill cannot be for', async () => {
    await expect(save(null, { lines: [{ accountId: acct['1000']!, description: '', amountCents: 100, matterId: null }] })).rejects.toThrow(/bank account/)
    await expect(save(null, { lines: [{ accountId: acct['2100']!, description: '', amountCents: 100, matterId: null }] })).rejects.toThrow(/Trust/)
    await expect(save(null, { dueOn: '2026-10-01', lines: [{ accountId: acct['6100']!, description: '', amountCents: 100, matterId: null }] })).rejects.toThrow(/due date/)
  })

  it('a part payment charges the first line, and the rest from the card finishes the bill', async () => {
    const [b] = await db.select().from(bills)
    const first = await pay(b!.id, 10000, checking)
    expect(first.bill).toMatchObject({ paidCents: 10000, status: 'open' })
    expect(await balance('6100')).toBe(10000)
    expect(await balance('6750')).toBe(0)
    expect(await balance('1000')).toBe(-10000)

    await expect(pay(b!.id, 26001, card)).rejects.toThrow(/more than the balance/)
    await expect(pay(b!.id, 100, trust)).rejects.toThrow(/trust/)
    const rest = await pay(b!.id, 26000, card, '2026-11-12')
    expect(rest.bill).toMatchObject({ paidCents: 36000, status: 'paid' })
    expect(await balance('6100')).toBe(30000)
    expect(await balance('6750')).toBe(6000)
    expect(await balance('2000')).toBe(26000)
    await expect(pay(b!.id, 1, checking)).rejects.toThrow(/already paid/)
    expect(await openBills(db)).toHaveLength(0)
  })

  it('a paid bill cannot be changed or voided until its payments are removed', async () => {
    const [b] = await db.select().from(bills)
    await expect(save(b!.id, { lines: [{ accountId: acct['6100']!, description: '', amountCents: 100, matterId: null }] })).rejects.toThrow(/payments on it/)
    await expect(db.transaction(tx => voidBill(tx, b!.id))).rejects.toThrow(/payments on it/)
  })

  it('removing a payment reverses it and reopens the bill', async () => {
    const [b] = await db.select().from(bills)
    const paid = await db.select().from(billPayments).where(eq(billPayments.amountCents, 26000))
    const { bill } = await db.transaction(tx => removeBillPayment(tx, paid[0]!.id, userId, '2026-11-12'))
    expect(bill).toMatchObject({ paidCents: 10000, status: 'open' })
    expect(await balance('2000')).toBe(0)
    expect(await balance('6750')).toBe(0)
    expect(await balance('6100')).toBe(10000)
    expect((await loadBill(db, b!.id)).payments).toHaveLength(1)
  })

  it('counts bill payments toward the vendor\'s 1099 total and the vendor summary', async () => {
    const totals = await payeeTotals(db, 2026)
    expect(totals.find(t => t.id === vendor)).toMatchObject({ bankCents: 10000, cardCents: 0, vendor1099: true })
    const [v] = await vendorSummaries(db, 2026, '2026-12-05')
    expect(v).toMatchObject({ id: vendor, bills: 1, openCents: 26000, overdueCents: 26000, billedCents: 36000, paidCents: 10000, lastPaid: '2026-11-10' })
    const list = await listBills(db, { status: 'open' }, '2026-11-28')
    expect(list.totals).toMatchObject({ openCents: 26000, openCount: 1, overdueCents: 0, soonCents: 26000, soonCount: 1 })
    expect(list.rows[0]).toMatchObject({ vendor: 'Dana Reyes', onMatter: true, lastPaidOn: '2026-11-10' })
  })

  it('offers the unpaid bill on a matching bank line and records the payment from it', async () => {
    await bring(checking, 'Posting Date,Description,Amount\n11/20/2026,ZELLE TO DANA REYES,-260.00\n11/21/2026,ACH DEBIT REGUS,-1200.00\n')
    const rows = await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })
    const zelle = rows.find(r => r.description.includes('DANA'))!
    expect(zelle.bills.map(b => b.vendor)).toEqual(['Dana Reyes'])
    expect(rows.find(r => r.description.includes('REGUS'))!.bills).toEqual([])

    const [b] = await db.select().from(bills)
    await expect(db.transaction(tx => payBillsFromBank(tx, zelle.id, { bills: [{ billId: b!.id, amountCents: 25000 }] }, userId))).rejects.toThrow(/do not add up/)
    const { row } = await db.transaction(tx => payBillsFromBank(tx, zelle.id, { bills: [{ billId: b!.id, amountCents: 26000 }] }, userId))
    expect(row).toMatchObject({ status: 'matched', payeeId: vendor })
    const after = await loadBill(db, b!.id)
    expect(after).toMatchObject({ status: 'paid', paidCents: 36000 })
    expect(after.payments.at(-1)).toMatchObject({ paidOn: '2026-11-20', amountCents: 26000, matched: true, bankTransactionId: zelle.id })
    expect(await balance('1000')).toBe(-36000)
    expect(await balance('6750')).toBe(6000)
    // Not counted twice: once as the bill payment, never again as the bank line.
    expect((await payeeTotals(db, 2026)).find(t => t.id === vendor)).toMatchObject({ bankCents: 36000 })
  })

  it('a payment tied to a bank line is undone on the bank line, which reopens the bill', async () => {
    const zelle = await line('DANA REYES')
    const paid = await db.select().from(billPayments).where(eq(billPayments.bankTransactionId, zelle.id))
    await expect(db.transaction(tx => removeBillPayment(tx, paid[0]!.id, userId))).rejects.toThrow(/Bank tab/)
    await db.transaction(tx => undoTxn(tx, zelle.id, userId))
    const [b] = await db.select().from(bills)
    expect(b).toMatchObject({ status: 'open', paidCents: 10000 })
    expect(await balance('1000')).toBe(-10000)
    expect((await line('DANA REYES')).status).toBe('new')
  })

  it('a payment recorded by hand is found later as already in the books', async () => {
    const { bill } = await db.transaction(tx => saveBill(tx, null, BillInput.parse({ vendorId: landlord, billedOn: '2026-11-15', dueOn: '2026-11-25', lines: [{ accountId: acct['6500']!, description: 'December rent', amountCents: 120000 }] }), userId))
    await pay(bill.id, 120000, checking, '2026-11-20')
    const rows = await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })
    const regus = rows.find(r => r.description.includes('REGUS'))!
    expect(regus.bills).toEqual([])
    expect(regus.candidates.filter(c => c.exact)).toHaveLength(1)
    await db.transaction(tx => matchToBooks(tx, regus.id, [regus.candidates[0]!.lineId]))
    expect(await balance('1000')).toBe(-130000)
    expect(await balance('6500')).toBe(120000)
  })

  it('voiding an unpaid bill takes its cost off the matter, unless that cost is already invoiced', async () => {
    const { bill } = await save(null, { lines: [{ accountId: acct['6750']!, description: 'Search report', amountCents: 9000, matterId: matter }] })
    const draft = await db.transaction(tx => createDraft(tx, { matterId: matter }, userId))
    await expect(db.transaction(tx => voidBill(tx, bill.id))).rejects.toThrow(/on an invoice/)
    await db.execute(sql`update expenses set invoice_id = null where invoice_id = ${draft.id}`)
    const { bill: after } = await db.transaction(tx => voidBill(tx, bill.id))
    expect(after.status).toBe('void')
    expect((await db.select().from(expenses).where(eq(expenses.matterId, matter))).map(e => e.amountCents)).toEqual([6000])
    await expect(pay(bill.id, 100, checking)).rejects.toThrow(/void/)
  })

  it('an expense from Time and expenses can also be a bill to pay, and the two stay in step', async () => {
    const [exp] = await db.insert(expenses).values({ matterId: matter, userId, incurredOn: '2026-11-18', amountCents: 35000, description: 'Foreign filing fee', kind: 'hard', billable: false, category: 'Filing fees', vendorId: vendor }).returning()
    const bill = await db.transaction(tx => billForExpense(tx, exp!.id, { number: 'F-77', dueOn: '2026-12-18', accountId: null }, userId))
    expect(bill).toMatchObject({ vendorId: vendor, totalCents: 35000, billedOn: '2026-11-18', status: 'open' })
    const loaded = await loadBill(db, bill.id)
    expect(loaded!.lines).toMatchObject([{ code: '6750', amountCents: 35000, matterId: matter }])
    await expect(db.transaction(tx => billForExpense(tx, exp!.id, { number: null, dueOn: null, accountId: null }, userId))).rejects.toThrow(/accounts payable/)

    // Changing the expense changes the bill while it is unpaid.
    await db.update(expenses).set({ amountCents: 36000 }).where(eq(expenses.id, exp!.id))
    await db.transaction(tx => syncBillFromExpense(tx, { id: exp!.id, amountCents: 36000, matterId: matter }))
    expect((await loadBill(db, bill.id))!.totalCents).toBe(36000)

    // Changing the bill keeps the expense, with its category and non-billable choice.
    await save(bill.id, { billedOn: '2026-11-18', lines: [{ accountId: acct['6750']!, description: 'Foreign filing fee', amountCents: 37000, matterId: matter }] })
    const [kept] = await db.select().from(expenses).where(eq(expenses.id, exp!.id))
    expect(kept).toMatchObject({ amountCents: 37000, billable: false, category: 'Filing fees' })

    await pay(bill.id, 10000, checking, '2026-11-19')
    await expect(db.transaction(tx => syncBillFromExpense(tx, { id: exp!.id, amountCents: 1, matterId: matter }))).rejects.toThrow(/has payments/)
    expect(await expenseBill(db, exp!.id)).toMatchObject({ billId: bill.id, paidCents: 10000 })

    const [noVendor] = await db.insert(expenses).values({ matterId: matter, userId, incurredOn: '2026-11-18', amountCents: 500, description: 'Postage', kind: 'soft', billable: true }).returning()
    await expect(db.transaction(tx => billForExpense(tx, noVendor!.id, { number: null, dueOn: null, accountId: null }, userId))).rejects.toThrow(/paid to/)
    await db.delete(expenses).where(eq(expenses.id, noVendor!.id))
  })

  it('an existing expense already paid cannot become a bill', async () => {
    const [paid] = await db.insert(expenses).values({ matterId: matter, userId, incurredOn: '2026-11-18', amountCents: 800, description: 'Courier', kind: 'hard', vendorId: vendor }).returning()
    const [line] = await db.insert(bankTransactions).values({ bankAccountId: checking, postedOn: '2026-11-18', description: 'COURIER', amountCents: -800, fingerprint: `exp-bill-${paid!.id}`, status: 'posted', expenseId: paid!.id }).returning()
    await expect(db.transaction(tx => billForExpense(tx, paid!.id, { number: null, dueOn: null, accountId: null }, userId))).rejects.toThrow(/bank or card/)
    await db.delete(bankTransactions).where(eq(bankTransactions.id, line!.id))
    await db.delete(expenses).where(eq(expenses.id, paid!.id))
  })

  describe('a cost copied from Clio', () => {
    let nextClio = 987654000
    let draftId: string | undefined
    // Its own matter and vendors, so nothing here shows in the other tests' totals.
    let matter: string
    let vendor: string
    let otherVendor: string
    beforeAll(async () => {
      const [status] = await db.select().from(matterStatuses).limit(1)
      const people = await db.insert(contacts).values(['Island Associates', 'Harbor Associates', 'Larkspur Foods'].map(n => ({ type: 'company' as const, displayName: n, companyName: n }))).returning()
      vendor = people[0]!.id
      otherVendor = people[1]!.id
      const [m] = await db.insert(matters).values({ clientId: people[2]!.id, statusId: status!.id, openedOn: '2026-10-01', number: '0050', title: 'Annual maintenance', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
      matter = m!.id
    })
    const clioCost = async (over: Partial<typeof expenses.$inferInsert> = {}) => (await db.insert(expenses).values({
      matterId: matter, userId, incurredOn: '2026-11-04', amountCents: 82900, description: 'Foreign associate invoice', category: 'Foreign associate', kind: 'hard', billable: true, vendorId: vendor, clioId: nextClio++, ...over
    }).returning())[0]!
    const toBill = (expenseId: string, over: Partial<{ vendorId: string | null, number: string | null, dueOn: string | null }> = {}) =>
      db.transaction(tx => billForExpense(tx, expenseId, { number: null, dueOn: null, accountId: null, ...over }, userId))
    const costs = async () => (await db.select({ id: expenses.id }).from(expenses).where(eq(expenses.matterId, matter))).length
    const invoiced = async (id: string) => {
      if (!draftId) {
        draftId = (await db.transaction(tx => createDraft(tx, { matterId: matter }, userId))).id
        await db.update(expenses).set({ invoiceId: null }).where(eq(expenses.invoiceId, draftId))
      }
      await db.update(expenses).set({ invoiceId: draftId }).where(eq(expenses.id, id))
    }

    it('becomes a bill to pay without a second cost, and is paid like any other', async () => {
      const cost = await clioCost()
      const before = await costs()
      expect((await clioCostsToBill(db)).map(c => c.id)).toContain(cost.id)
      const bill = await toBill(cost.id, { number: '820677', dueOn: '2026-12-30' })
      expect(bill).toMatchObject({ vendorId: vendor, number: '820677', dueOn: '2026-12-30', billedOn: '2026-11-04', totalCents: 82900, status: 'open' })
      expect(await costs()).toBe(before)
      expect((await openBills(db)).map(b => b.id)).toContain(bill.id)
      expect((await clioCostsToBill(db)).map(c => c.id)).not.toContain(cost.id)
      await expect(toBill(cost.id)).rejects.toThrow(/accounts payable/)
      await pay(bill.id, 82900, checking)
      expect((await loadBill(db, bill.id)).status).toBe('paid')
      expect(await costs()).toBe(before)
    })

    it('stays on its matter when the bill is deleted, even once invoiced, and can become a bill again', async () => {
      const cost = await clioCost()
      const bill = await toBill(cost.id)
      await invoiced(cost.id)
      const { bill: after } = await db.transaction(tx => voidBill(tx, bill.id))
      expect(after.status).toBe('void')
      const [kept] = await db.select().from(expenses).where(eq(expenses.id, cost.id))
      expect(kept).toMatchObject({ amountCents: 82900, description: 'Foreign associate invoice', clioId: cost.clioId })
      expect((await clioCostsToBill(db)).map(c => c.id)).toContain(cost.id)
      expect((await toBill(cost.id)).status).toBe('open')
    })

    it('already invoiced to the client: the bill can get a number and due date, but not another amount', async () => {
      const cost = await clioCost()
      const bill = await toBill(cost.id)
      await invoiced(cost.id)
      const lines = (amountCents: number) => [{ accountId: acct['6750']!, description: 'Reworded here', amountCents, matterId: matter }]
      const { bill: saved } = await save(bill.id, { vendorId: vendor, billedOn: '2026-11-04', number: 'A-1', dueOn: '2027-01-15', lines: lines(82900) })
      expect(saved).toMatchObject({ number: 'A-1', dueOn: '2027-01-15', totalCents: 82900 })
      expect((await db.select().from(expenses).where(eq(expenses.id, cost.id)))[0]).toMatchObject({ description: 'Foreign associate invoice', amountCents: 82900 })
      expect(await expenseBill(db, cost.id)).toMatchObject({ billId: bill.id })
      await expect(save(bill.id, { vendorId: vendor, billedOn: '2026-11-04', lines: lines(90000) })).rejects.toThrow(/invoice/)
      // Billed on an invoice that was not copied: the same.
      const elsewhere = await clioCost({ billedInClio: true })
      const other = await toBill(elsewhere.id)
      await expect(save(other.id, { vendorId: vendor, billedOn: '2026-11-04', lines: lines(90000) })).rejects.toThrow(/invoice/)
    })

    it('cannot be moved off its matter by changing the bill, which would make a second cost', async () => {
      const cost = await clioCost()
      const bill = await toBill(cost.id)
      const before = await costs()
      await expect(save(bill.id, { vendorId: vendor, billedOn: '2026-11-04', lines: [{ accountId: acct['6750']!, description: 'x', amountCents: 82900, matterId: null }] })).rejects.toThrow(/copied from Clio/)
      expect(await costs()).toBe(before)
    })

    it('needs a vendor, which can be chosen on the way', async () => {
      const cost = await clioCost({ vendorId: null })
      await expect(toBill(cost.id)).rejects.toThrow(/paid to/)
      const bill = await toBill(cost.id, { vendorId: otherVendor })
      expect(bill.vendorId).toBe(otherVendor)
      expect((await db.select().from(expenses).where(eq(expenses.id, cost.id)))[0]!.vendorId).toBe(otherVendor)
    })

    it('is flagged when the same vendor and amount were already entered here by hand', async () => {
      const cost = await clioCost({ amountCents: 66611, vendorId: otherVendor })
      const flag = async () => (await clioCostsToBill(db)).find(c => c.id === cost.id)!.sameAsBill
      expect(await flag()).toBeNull()
      const { bill } = await save(null, { vendorId: otherVendor, number: '820841', billedOn: '2026-11-05', lines: [{ accountId: acct['6750']!, description: 'By hand', amountCents: 66611, matterId: null }] })
      expect(await flag()).toMatchObject({ id: bill.id, number: '820841', billedOn: '2026-11-05' })
      await db.transaction(tx => voidBill(tx, bill.id))
      expect(await flag()).toBeNull()
    })

    it('leaves out costs that were written off, paid from the bank, soft, or entered here', async () => {
      const off = await clioCost({ writtenOff: true })
      const soft = await clioCost({ kind: 'soft' })
      const here = await clioCost({ clioId: null })
      const paid = await clioCost()
      await db.insert(bankTransactions).values({ bankAccountId: checking, postedOn: '2026-11-18', description: 'ASSOCIATE', amountCents: -82900, fingerprint: `clio-cost-${paid.id}`, status: 'posted', expenseId: paid.id })
      const ids = (await clioCostsToBill(db)).map(c => c.id)
      for (const c of [off, soft, here, paid]) expect(ids).not.toContain(c.id)
      await expect(toBill(paid.id)).rejects.toThrow(/bank or card/)
    })
  })

  it('an expense marked paid waits for its bank line, posts nothing until then, and stays out of accounts payable', async () => {
    const before = await balance('6500')
    const { bill } = await save(null, { number: 'R-12', paid: { on: '2026-11-25', from: checking }, lines: [{ accountId: acct['6500']!, description: 'December rent', amountCents: 123400, matterId: null }] })
    expect(bill).toMatchObject({ status: 'open', markedPaidOn: '2026-11-25', markedPaidFrom: checking, paidCents: 0 })
    expect(await balance('6500')).toBe(before)
    const lists = await listBills(db, { status: 'open' }, '2026-12-01')
    expect(lists.rows.some(r => r.id === bill.id)).toBe(false)
    expect((await listBills(db, { status: 'waiting' }, '2026-12-01')).rows.map(r => r.id)).toContain(bill.id)
    expect(lists.totals.waitingCents).toBeGreaterThanOrEqual(123400)
    // Flagged once it has waited more than ten days.
    expect((await listBills(db, { status: 'waiting' }, '2026-12-10')).totals.staleCount).toBeGreaterThanOrEqual(1)
    // The bank line pays it, and the books then show it.
    const sugg = billSuggestions({ amountCents: -123400, description: 'ACH DEBIT' }, await openBills(db))
    expect(sugg[0]!.id).toBe(bill.id)
    await pay(bill.id, 123400, checking, '2026-11-26')
    const [after] = await db.select().from(bills).where(eq(bills.id, bill.id))
    expect(after).toMatchObject({ status: 'paid', markedPaidOn: null })
    expect(await balance('6500') - before).toBe(123400)
  })

  it('an expense paid personally is in the books at once, owed back to the owner', async () => {
    const owed = await balance('2300')
    const { bill } = await save(null, { paid: { on: '2026-11-20', from: null }, lines: [{ accountId: acct['6550']!, description: 'Software', amountCents: 4900, matterId: null }] })
    expect(bill).toMatchObject({ status: 'paid', paidCents: 4900 })
    expect(await balance('2300') - owed).toBe(4900)
    const loaded = await loadBill(db, bill.id)
    expect(loaded.payments[0]).toMatchObject({ paidPersonally: true, from: 'you, personally' })
    await db.transaction(tx => removeBillPayment(tx, loaded.payments[0]!.id, userId, '2026-11-21'))
    expect(await balance('2300')).toBe(owed)
    await db.transaction(tx => voidBill(tx, bill.id))
  })

  it('a firm cost on a matter is kept on the matter but not billed to the client', async () => {
    const { bill } = await save(null, { lines: [{ accountId: acct['6750']!, description: 'Courier we absorb', amountCents: 2100, matterId: matter, billable: false, category: 'Courier and postage' }] })
    const [cost] = await db.select().from(expenses).where(sql`${expenses.id} = (select expense_id from bill_lines where bill_id = ${bill.id})`)
    expect(cost).toMatchObject({ billable: false, category: 'Courier and postage', amountCents: 2100 })
    await db.transaction(tx => voidBill(tx, bill.id))
  })

  it('lists one vendor\'s bill history, and keeps the internal note off the client\'s cost', async () => {
    const all = await listBills(db, { status: 'all' }, '2026-12-01')
    const mine = await listBills(db, { status: 'all', vendorId: landlord }, '2026-12-01')
    expect(mine.rows.length).toBeGreaterThan(0)
    expect(mine.rows.length).toBeLessThan(all.rows.length)
    expect(mine.rows.every(r => r.vendorId === landlord)).toBe(true)

    const { bill } = await save(null, { number: 'N-1', memo: 'Internal: dispute this one', lines: [{ accountId: acct['6750']!, description: '', amountCents: 1200, matterId: matter }] })
    const [cost] = await db.select().from(expenses).where(sql`${expenses.id} = (select expense_id from bill_lines where bill_id = ${bill.id})`)
    expect(cost!.description).toBe('Invoice N-1')
    await db.transaction(tx => voidBill(tx, bill.id))
  })

  it('a cost advanced for a client and its repayment cancel out, leaving profit untouched', async () => {
    const [client] = await db.insert(contacts).values({ type: 'company', companyName: 'Fresh Client', displayName: 'Fresh Client' }).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [m] = await db.insert(matters).values({ number: 9001, title: 'Advance test', clientId: client!.id, statusId: status!.id, openedOn: '2026-11-01', billingMode: 'hourly' } as typeof matters.$inferInsert).returning()
    const [newVendor] = await db.insert(contacts).values({ type: 'company', companyName: 'Foreign Associates', displayName: 'Foreign Associates' }).returning()
    expect(newVendor!.isVendor).toBe(false)
    const before = { advanced: await balance('1300'), paidCosts: await balance('6750'), passedOn: await balance('4100') }

    // A filing fee billed by a vendor (advanced) and postage passed on (overhead).
    const [fee] = await db.insert(expenses).values({ matterId: m!.id, userId, incurredOn: '2026-11-20', amountCents: 50000, description: 'Filing fee', kind: 'hard', billable: true, vendorId: newVendor!.id }).returning()
    await db.insert(expenses).values({ matterId: m!.id, userId, incurredOn: '2026-11-20', amountCents: 1500, description: 'Postage', kind: 'soft', billable: true })
    const bill = await db.transaction(tx => billForExpense(tx, fee!.id, { number: null, dueOn: null, accountId: null }, userId))
    expect((await loadBill(db, bill.id))!.lines[0]!.code).toBe('1300')
    // Entering a bill for someone makes them a vendor.
    expect((await db.select().from(contacts).where(eq(contacts.id, newVendor!.id)))[0]!.isVendor).toBe(true)

    await pay(bill.id, 50000, checking, '2026-11-21')
    expect(await balance('1300') - before.advanced).toBe(50000)

    const invoiceId = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId: m!.id }, userId)
      return (await issueInvoice(tx, draft.id, '2026-11-22')).id
    })
    await db.transaction(async (tx) => {
      const journalEntryId = await postPaymentEntry(tx, { invoiceId, date: '2026-11-25', amountCents: 51500, label: 'invoice', matterId: m!.id, clientId: client!.id }, userId)
      await tx.insert(payments).values({ invoiceId, receivedOn: '2026-11-25', amountCents: 51500, method: 'check', journalEntryId })
    })
    // The advance is repaid in full, the postage counts as income, and no expense was recorded for the fee.
    expect(await balance('1300') - before.advanced).toBe(0)
    expect(await balance('4100') - before.passedOn).toBe(1500)
    expect(await balance('6750') - before.paidCosts).toBe(0)
  })

  it('respects a closed period', async () => {
    const [b] = await db.select().from(bills).where(eq(bills.status, 'open'))
    await db.transaction(tx => putSetting(tx, 'books', { lockedThrough: '2026-11-30' }))
    await expect(pay(b!.id, 100, checking, '2026-11-29')).rejects.toThrow(/closed through/)
    await db.transaction(tx => putSetting(tx, 'books', { lockedThrough: null }))
  })

  it('several expenses marked paid with one check wait together, and the check\'s line pays all of them in one click', async () => {
    const save2 = (number: string, cents: number) => save(null, { number, lines: [{ accountId: acct['6100']!, description: 'Work', amountCents: cents, matterId: null }] }).then(r => r.bill)
    const a = await save2('MP-1', 12300)
    const b = await save2('MP-2', 4500)
    await expect(db.transaction(tx => markBillsPaid(tx, { billIds: [a.id, b.id], on: '2026-11-25', from: trust }))).rejects.toThrow(/trust/)
    await db.transaction(tx => markBillsPaid(tx, { billIds: [a.id, b.id], on: '2026-11-25', from: checking }))
    expect((await listBills(db, { status: 'waiting' }, '2026-11-26')).rows.map(r => r.number).sort()).toEqual(['MP-1', 'MP-2'])
    await bring(checking, 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nCHECK,11/27/2026,CHECK 1042,-168.00,CHECK_PAID,,1042\n')
    const l = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 }) as any[]).find(x => x.amountCents === -16800)
    expect(l.bills).toEqual([])
    expect(l.billSet.map((x: any) => x.number).sort()).toEqual(['MP-1', 'MP-2'])
    await db.transaction(tx => payBillsFromBank(tx, l.id, { bills: l.billSet.map((x: any) => ({ billId: x.id, amountCents: x.balanceCents })) }, userId))
    const pa = (await loadBill(db, a.id)).payments
    expect((await loadBill(db, a.id)).status).toBe('paid')
    expect(pa[0]).toMatchObject({ groupCents: 16800, matched: true, reference: '1042' })
    expect((await loadBill(db, b.id)).markedPaidOn).toBeNull()
  })

  it('one payment recorded for several bills from different vendors leaves one bank line to match them all', async () => {
    const one = (await save(null, { number: 'R-1', lines: [{ accountId: acct['6100']!, description: 'A', amountCents: 7300, matterId: null }] })).bill
    const two = (await db.transaction(tx => saveBill(tx, null, BillInput.parse({ vendorId: landlord, billedOn: '2026-11-01', number: 'R-2', lines: [{ accountId: acct['6100']!, description: 'B', amountCents: 2900, matterId: null }] }), userId))).bill
    await expect(db.transaction(tx => payBills(tx, { paidOn: '2026-11-28', bankAccountId: checking, reference: null, method: 'ach', feeCents: 0, bills: [{ billId: one.id, amountCents: 7300 }, { billId: one.id, amountCents: 1 }] }, userId))).rejects.toThrow(/twice/)
    await expect(db.transaction(tx => payBills(tx, { paidOn: '2026-11-28', bankAccountId: checking, reference: null, method: 'ach', feeCents: 0, bills: [{ billId: one.id, amountCents: 7300 }, { billId: two.id, amountCents: 2901 }] }, userId))).rejects.toThrow(/more than the balance/)
    // Nothing was kept from the refused attempt.
    expect((await loadBill(db, one.id)).paidCents).toBe(0)
    await db.transaction(tx => payBills(tx, { paidOn: '2026-11-28', bankAccountId: checking, reference: null, method: 'ach', feeCents: 0, bills: [{ billId: one.id, amountCents: 7300 }, { billId: two.id, amountCents: 2900 }] }, userId))
    await bring(checking, 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,11/28/2026,ONLINE PAYMENT,-102.00,ACH_DEBIT,,\n')
    const l = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 }) as any[]).find(x => x.amountCents === -10200)
    const exact = l.candidates.find((c: any) => c.exact)
    expect(exact.together).toHaveLength(2)
    await db.transaction(tx => matchToBooks(tx, l.id, exact.together))
    expect((await loadBill(db, two.id)).payments[0]).toMatchObject({ matched: true, together: [{ number: 'R-1' }] })
  })

  it('a wire for a yen invoice, a little off the estimate, pays it in full from the bank line and sets what it cost', async () => {
    const [sugimura] = await db.insert(contacts).values({ type: 'company', displayName: 'Sugimura & Partners', companyName: 'Sugimura & Partners' }).returning()
    const { bill } = await db.transaction(tx => saveBill(tx, null, BillInput.parse({
      vendorId: sugimura!.id, billedOn: '2026-12-01', number: '2026-031838', currency: 'JPY', rate: 0.0066,
      lines: [{ accountId: acct['1300']!, description: 'Trademark renewal, Japan', amountCents: 1, foreignAmount: 83600, matterId: matter }]
    }), userId))
    expect(bill).toMatchObject({ currency: 'JPY', totalCents: 55176, foreignTotal: '83600.00' })
    expect((await listBills(db, { status: 'open' }, '2026-12-02')).rows.find(r => r.id === bill.id)).toMatchObject({ currency: 'JPY', foreignTotal: '83600.00' })
    await bring(checking, 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,12/03/2026,WIRE TO SUGIMURA PARTNERS,-568.40,WIRE_OUTGOING,,\n')
    const l = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 }) as any[]).find(x => x.amountCents === -56840)
    expect(l.bills.map((b: any) => b.id)).toEqual([bill.id])
    // Without settling, $568.40 is more than the $551.76 estimate left on it.
    await expect(db.transaction(tx => payBillsFromBank(tx, l.id, { bills: [{ billId: bill.id, amountCents: 56840 }] }, userId))).rejects.toThrow(/more than the balance/)
    await db.transaction(tx => payBillsFromBank(tx, l.id, { bills: [{ billId: bill.id, amountCents: 56840, settle: true }] }, userId))
    const after = await loadBill(db, bill.id)
    expect(after).toMatchObject({ status: 'paid', totalCents: 56840, paidCents: 56840, currency: 'JPY', foreignTotal: '83600.00' })
    expect(Number(after.rate)).toBeCloseTo(568.4 / 83600, 8)
    const [cost] = await db.select().from(expenses).where(eq(expenses.id, after.lines[0]!.expenseId!))
    expect(cost!.amountCents).toBe(56840)
  })

  it('a draft invoice lists its costs whose vendor is not paid yet, flagging an estimate in another currency', async () => {
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [client] = await db.select().from(contacts).where(eq(contacts.displayName, 'Halcyon Robotics, Inc.'))
    const [m] = await db.insert(matters).values({ clientId: client!.id, statusId: status!.id, openedOn: '2026-12-01', number: '0099', title: 'Japan renewal', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    const [sugimura] = await db.select().from(contacts).where(eq(contacts.displayName, 'Sugimura & Partners'))
    const yen = (await db.transaction(tx => saveBill(tx, null, BillInput.parse({
      vendorId: sugimura!.id, billedOn: '2026-12-05', number: 'JP-9', currency: 'JPY', rate: 0.0066,
      lines: [{ accountId: acct['1300']!, description: 'Renewal fees', amountCents: 1, foreignAmount: 10000, matterId: m!.id }]
    }), userId))).bill
    const usd = (await save(null, { number: 'D-9', lines: [{ accountId: acct['1300']!, description: 'Courier', amountCents: 2500, matterId: m!.id }] })).bill
    await pay(usd.id, 2500, checking, '2026-12-05')
    const draft = await db.transaction(tx => createDraft(tx, { matterId: m!.id }, userId))
    const { unpaidCosts } = await loadInvoice(db, draft.id)
    expect(unpaidCosts).toEqual([expect.objectContaining({ billId: yen.id, vendor: 'Sugimura & Partners', number: 'JP-9', amountCents: 6600, currency: 'JPY', foreignAmount: 10000, estimated: true, markedPaidOn: null })])
  })
})
