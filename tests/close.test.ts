/** Closing the loop: reconciling a bank account against its statement, and closing a period. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bankTransactions, contacts, expenses, invoiceCredits, invoices, journalLines, ledgerAccounts, matterStatuses, matters, payments, timeEntries, users } from '../server/db/schema'
import { createDraft, issueInvoice } from '../server/utils/billing'
import { recordTrust, removePayment } from '../server/utils/trust'
import { guessPaymentMethod } from '../shared/bank'
import { accountTotals, postManualEntry, reverseManualEntry } from '../server/utils/accounting'
import { categorize, completeBankReconciliation, ignoreTxn, importBankFile, listBankReconciliations, listBankTransactions, matchToBooks, payInvoicesFromBank, payeeTotals, reconcileBank, undoTxn } from '../server/utils/bank'
import { lockedThrough } from '../server/utils/ledger'
import { putSetting } from '../server/utils/settings'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('reconciling and closing', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let checking: string
  let card: string
  const acct: Record<string, string> = {}
  const entry = (date: string, memo: string, lines: [string, number, number][]) =>
    db.transaction(tx => postManualEntry(tx, { date, memo, lines: lines.map(([code, debitCents, creditCents]) => ({ accountId: acct[code]!, debitCents, creditCents })) }, userId))
  const bring = (bankAccountId: string, text: string) =>
    db.transaction(tx => importBankFile(tx, bankAccountId, { fileName: 'a.csv', text, flip: false, preview: false }, userId))
  const line = async (like: string) => (await db.select().from(bankTransactions).where(sql`${bankTransactions.description} ilike ${`%${like}%`}`))[0]!
  const post = (id: string, code: string, cents: number) => db.transaction(tx => categorize(tx, id, { splits: [{ accountId: acct[code]!, amountCents: cents }] }, userId))
  const check = (id: string, date: string, balanceCents: number) => reconcileBank(db, id, { date, balanceCents })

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

    await entry('2026-10-01', 'Opening balances', [['1000', 1000000, 0], ['3900', 0, 1000000]])
    await entry('2026-10-28', 'Payment on invoice 1001', [['1000', 50000, 0], ['4000', 0, 50000]])
    await bring(checking, 'Posting Date,Description,Amount\n10/05/2026,REGUS RENT,-200.00\n10/20/2026,MYSTERY DEBIT,-50.00\n10/30/2026,CHECK 2001,-75.00\n10/31/2026,MONTHLY SERVICE FEE,-30.00\n11/02/2026,DEPOSIT,500.00\n')
    await post((await line('REGUS')).id, '6500', 20000)
    await db.transaction(async tx => ignoreTxn(tx, (await line('SERVICE FEE')).id, 'Refunded next month'))
    const dep = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })).find(l => l.description === 'DEPOSIT')!
    await db.transaction(tx => matchToBooks(tx, dep.id, [dep.candidates[0]!.lineId]))
    // The check cleared on October 30 but was only written up in November.
    await entry('2026-11-03', 'Check 2001, supplies', [['6400', 7500, 0], ['1000', 0, 7500]])
    const chk = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })).find(l => l.description === 'CHECK 2001')!
    await db.transaction(tx => matchToBooks(tx, chk.id, [chk.candidates[0]!.lineId]))
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('explains the gap between the statement and the books at month end', async () => {
    // The bank really held 10,000 - 200 - 50 - 75 - 30 = 9,645.00 on October 31.
    const view = await check(checking, '2026-10-31', 964500)
    expect(view.booksCents).toBe(1000000 + 50000 - 20000)
    expect(view.agrees).toBe(true)
    expect(view.toReview).toBe(1)
    expect(view.items.map(i => [i.kind, i.amountCents])).toEqual([
      ['bank_only', -5000], // waiting for review
      ['books_only', 50000], // recorded October 28, deposited November 2
      ['bank_only', -7500], // cleared October 30, written up November 3
      ['bank_only', -3000] // left out of the books
    ])
    const off = await check(checking, '2026-10-31', 960000)
    expect(off).toMatchObject({ agrees: false, differenceCents: -4500, expectedCents: 964500 })
  })

  it('agrees a month later once the timing items have caught up', async () => {
    // 9,645.00 + 500.00 deposit.
    const view = await check(checking, '2026-11-30', 1014500)
    expect(view.agrees).toBe(true)
    expect(view.items.map(i => i.amountCents)).toEqual([-5000, -3000])
    // Entering the mystery debit clears it from the list without changing what the statement should say.
    await post((await line('MYSTERY')).id, '6900', 5000)
    const after = await check(checking, '2026-11-30', 1014500)
    expect(after.agrees).toBe(true)
    expect(after.items.map(i => i.amountCents)).toEqual([-3000])
    expect(after.toReview).toBe(0)
  })

  it('never counts the opening balance or a reversed entry as outstanding', async () => {
    const wrong = await entry('2026-10-10', 'Entered by mistake', [['6400', 9900, 0], ['1000', 0, 9900]])
    expect((await check(checking, '2026-10-31', 964500)).items.some(i => i.label === 'Entered by mistake')).toBe(true)
    await db.transaction(tx => reverseManualEntry(tx, wrong, 'mistake', userId))
    // Reversed today: at October 31 the mistake was still in the books, so it still shows there...
    const then = await check(checking, '2026-10-31', 964500)
    expect(then.agrees).toBe(true)
    // ...and is gone once the reversal is inside the period looked at.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date())
    const now = await reconcileBank(db, checking, { date: today, balanceCents: 1014500 })
    expect(now.items.some(i => i.label.includes('mistake'))).toBe(false)
    expect(now.items.some(i => i.label === 'Opening balances')).toBe(false)
    expect(now.agrees).toBe(true)
  })

  it('reconciles the card as an amount owed', async () => {
    await bring(card, 'Transaction Date,Post Date,Description,Category,Type,Amount,Memo\n10/09/2026,10/10/2026,WESTLAW,,Sale,-400.00,\n11/04/2026,11/05/2026,USPTO,,Sale,-350.00,\n')
    await post((await line('WESTLAW')).id, '6550', 40000)
    expect(await check(card, '2026-10-31', 40000)).toMatchObject({ booksCents: 40000, expectedCents: 40000, agrees: true })
    // The November charge is not in the books yet, but the statement shows it.
    expect(await check(card, '2026-11-30', 75000)).toMatchObject({ booksCents: 40000, expectedCents: 75000, agrees: true })
  })

  it('records a reconciliation only when it agrees', async () => {
    await expect(db.transaction(tx => completeBankReconciliation(tx, checking, { date: '2026-10-31', balanceCents: 1 }, userId))).rejects.toThrow(/do not agree/)
    await expect(reconcileBank(db, checking, { date: '2999-01-01', balanceCents: 0 })).rejects.toThrow(/future/)
    await db.transaction(tx => completeBankReconciliation(tx, checking, { date: '2026-10-31', balanceCents: 964500 }, userId))
    const history = await listBankReconciliations(db, checking)
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ statementDate: '2026-10-31', statementBalanceCents: 964500, by: 'Owner' })
  })

  it('lets nothing change inside a closed period', async () => {
    expect(await lockedThrough(db)).toBeNull()
    await putSetting(db, 'books', { lockedThrough: '2026-10-31' })
    await expect(entry('2026-10-15', 'Late', [['6400', 100, 0], ['1000', 0, 100]])).rejects.toThrow(/closed through October 31, 2026/)
    await expect(entry('2026-10-31', 'Late', [['6400', 100, 0], ['1000', 0, 100]])).rejects.toThrow(/closed through/)
    // Undoing a bank line would write a reversal on its own date, inside the closed month.
    await expect(db.transaction(async tx => undoTxn(tx, (await line('REGUS')).id, userId))).rejects.toThrow(/closed through/)
    // Bringing in and entering an old bank line is refused too.
    await bring(checking, 'Posting Date,Description,Amount\n10/12/2026,LATE ARRIVAL,-10.00\n')
    await expect(post((await line('LATE ARRIVAL')).id, '6900', 1000)).rejects.toThrow(/closed through/)
    // Later dates are unaffected, and reopening lifts it.
    await entry('2026-11-01', 'Fine', [['6400', 100, 0], ['1000', 0, 100]])
    await putSetting(db, 'books', { lockedThrough: null })
    await post((await line('LATE ARRIVAL')).id, '6900', 1000)
  })
})

suite('payees and client costs from the bank', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let checking: string
  let card: string
  let vendor: string
  let matterId: string
  const acct: Record<string, string> = {}
  const line = async (like: string) => (await db.select().from(bankTransactions).where(sql`${bankTransactions.description} ilike ${`%${like}%`}`).orderBy(bankTransactions.postedOn))[0]!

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
    const [v] = await db.insert(contacts).values({ type: 'person', displayName: 'Dana Reyes', firstName: 'Dana', lastName: 'Reyes' }).returning()
    vendor = v!.id
    const [client] = await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon', companyName: 'Halcyon' }).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [matter] = await db.insert(matters).values({ clientId: client!.id, statusId: status!.id, openedOn: '2026-10-01', number: '1', title: 'HALCYON word mark', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    matterId = matter!.id
    const bring = (id: string, text: string) => db.transaction(tx => importBankFile(tx, id, { fileName: 'a.csv', text, flip: false, preview: false }, userId))
    await bring(checking, 'Posting Date,Description,Amount\n10/05/2026,ZELLE TO DANA REYES,-900.00\n11/05/2026,ZELLE TO DANA REYES,-450.00\n')
    await bring(card, 'Post Date,Description,Amount\n10/07/2026,USPTO TEAS,-350.00\n10/09/2026,DANA REYES DESIGN,-120.00\n')
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('remembers who is paid along with the account, and totals payments by payee', async () => {
    const first = await line('ZELLE')
    await db.transaction(tx => categorize(tx, first.id, { splits: [{ accountId: acct['6100']!, amountCents: 90000 }], payeeId: vendor, remember: 'zelle to dana' }, userId))
    const second = (await db.select().from(bankTransactions).where(sql`${bankTransactions.status} = 'new' and ${bankTransactions.description} like 'ZELLE%'`))[0]!
    expect(second).toMatchObject({ suggestedAccountId: acct['6100'], payeeId: vendor })
    // Entering it from the row, with no payee given, keeps the remembered one.
    await db.transaction(tx => categorize(tx, second.id, { splits: [{ accountId: acct['6100']!, amountCents: 45000 }] }, userId))
    await db.transaction(async tx => categorize(tx, (await line('DANA REYES DESIGN')).id, { splits: [{ accountId: acct['6100']!, amountCents: 12000 }], payeeId: vendor }, userId))
    expect(await payeeTotals(db, 2026)).toEqual([{ id: vendor, name: 'Dana Reyes', vendor1099: false, address: null, bankCents: 135000, cardCents: 12000, count: 3 }])
    expect(await payeeTotals(db, 2025)).toEqual([])
    await expect(db.transaction(async tx => categorize(tx, (await line('USPTO')).id, { splits: [{ accountId: acct['6750']!, amountCents: 35000 }], payeeId: '00000000-0000-4000-8000-000000000009' }, userId))).rejects.toThrow(/payee/)
  })

  it('puts a card charge on a matter as a billable cost, and takes it back on undo', async () => {
    const fee = await line('USPTO')
    const done = await db.transaction(tx => categorize(tx, fee.id, { splits: [{ accountId: acct['6750']!, amountCents: 35000 }], matterExpense: { matterId, description: 'USPTO filing fee, one class' } }, userId))
    const [cost] = await db.select().from(expenses).where(eq(expenses.id, done.expenseId!))
    expect(cost).toMatchObject({ matterId, amountCents: 35000, incurredOn: '2026-10-07', kind: 'hard', billable: true, description: 'USPTO filing fee, one class', invoiceId: null })
    const tagged = await db.select().from(journalLines).where(eq(journalLines.entryId, done.journalEntryId!))
    expect(tagged.find(l => l.debitCents > 0)!.matterId).toBe(matterId)

    // Once billed, the charge cannot be pulled out from under the invoice.
    const invoiceId = await db.transaction(async tx => (await createDraft(tx, { matterId }, userId)).id)
    await expect(db.transaction(tx => undoTxn(tx, fee.id, userId))).rejects.toThrow(/on an invoice/)
    await db.update(expenses).set({ invoiceId: null }).where(eq(expenses.id, cost!.id))
    await db.delete(invoices).where(eq(invoices.id, invoiceId))
    await db.transaction(tx => undoTxn(tx, fee.id, userId))
    expect(await db.$count(expenses)).toBe(0)
    expect((await line('USPTO')).expenseId).toBeNull()

    // Money in, or a split, cannot be a matter cost.
    await expect(db.transaction(tx => categorize(tx, fee.id, { splits: [{ accountId: acct['6750']!, amountCents: 30000 }, { accountId: acct['6400']!, amountCents: 5000 }], matterExpense: { matterId } }, userId))).rejects.toThrow(/its own line/)
  })

  it('lets a trust statement line only be matched to a trust entry', async () => {
    const trust = (await db.select().from(bankAccounts)).find(b => b.kind === 'trust')!.id
    await db.transaction(tx => recordTrust(tx, { matterId, kind: 'deposit', date: '2026-11-02', amountCents: 100000, party: 'Halcyon', method: 'check', memo: 'Advance for filing fees' }, userId))
    await db.transaction(tx => importBankFile(tx, trust, { fileName: 't.csv', text: 'Posting Date,Description,Amount\n11/03/2026,DEPOSIT,1000.00\n11/10/2026,ZELLE TO DANA REYES,-15.00\n', flip: false, preview: false }, userId))
    const listed = await listBankTransactions(db, { bankAccountId: trust, status: 'new', limit: 50 })
    const dep = listed.find(l => l.description === 'DEPOSIT')!
    const stray = listed.find(l => l.description.startsWith('ZELLE'))!
    // The rule saved for the operating account's Zelle payments does not reach into trust.
    expect(stray.suggestedAccountId).toBeNull()
    await expect(db.transaction(tx => categorize(tx, stray.id, { splits: [{ accountId: acct['6050']!, amountCents: 1500 }] }, userId))).rejects.toThrow(/Trust screen/)
    expect(dep.candidates).toHaveLength(1)
    expect(dep.candidates[0]).toMatchObject({ exact: true, source: 'trust' })
    await db.transaction(tx => matchToBooks(tx, dep.id, [dep.candidates[0]!.lineId]))
    // The bank shows 985.00: the books' 1,000.00 less the line with no trust entry behind it.
    const view = await reconcileBank(db, trust, { date: '2026-11-30', balanceCents: 98500 })
    expect(view).toMatchObject({ booksCents: 100000, expectedCents: 98500, agrees: true, toReview: 1 })
  })

  it('records an unpaid invoice as paid straight from the deposit, and takes it back on undo', async () => {
    await db.insert(timeEntries).values({ matterId, userId, rateCents: 40000, workedOn: '2026-11-03', minutes: 60, description: 'Draft' })
    const invoiceId = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId }, userId)
      return (await issueInvoice(tx, draft.id, '2026-11-05')).id
    })
    const inv = async () => (await db.select().from(invoices).where(eq(invoices.id, invoiceId)))[0]!
    expect((await inv()).totalCents).toBe(40000)
    await db.transaction(tx => importBankFile(tx, checking, { fileName: 'd.csv', text: 'Details,Posting Date,Description,Amount,Type\nCREDIT,11/12/2026,REMOTE ONLINE DEPOSIT HALCYON,400.00,CHECK_DEPOSIT\nCREDIT,11/13/2026,ORIG CO NAME:SOMEONE,100.00,ACH_CREDIT\n', flip: false, preview: false }, userId))
    const listed = await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })
    const full = listed.find(l => l.amountCents === 40000)!
    const part = listed.find(l => l.amountCents === 10000)!
    // Only the deposit for exactly what is owed is offered the invoice.
    expect(full.invoices.map(i => i.id)).toEqual([invoiceId])
    expect(part.invoices).toEqual([])
    expect(guessPaymentMethod(full.description, full.bankType)).toBe('check')
    expect(guessPaymentMethod(part.description, part.bankType)).toBe('ach')

    const pay = (id: string, amountCents: number) => db.transaction(tx => payInvoicesFromBank(tx, id, { invoices: [{ invoiceId, amountCents }], method: 'check' }, userId))
    await expect(pay(full.id, 30000)).rejects.toThrow(/do not add up/)
    // A part payment from the smaller deposit, then undone.
    await pay(part.id, 10000)
    expect(await inv()).toMatchObject({ paidCents: 10000, status: 'issued' })
    await expect(pay(full.id, 40000)).rejects.toThrow(/more than the balance/)
    await db.transaction(tx => undoTxn(tx, part.id, userId))
    expect(await inv()).toMatchObject({ paidCents: 0, status: 'issued' })
    expect(await db.$count(payments)).toBe(0)

    const income = async () => (await accountTotals(db)).find(a => a.code === '4000')!.balanceCents
    const before = await income()
    const done = await pay(full.id, 40000)
    expect(done.row.status).toBe('matched')
    expect(await inv()).toMatchObject({ paidCents: 40000, status: 'paid' })
    const [payment] = await db.select().from(payments)
    expect(payment).toMatchObject({ invoiceId, amountCents: 40000, receivedOn: '2026-11-12', method: 'check', bankTransactionId: full.id })
    expect(await income()).toBe(before + 40000)
    // The deposit is in the books once, and nothing is left outstanding for it.
    const view = await reconcileBank(db, checking, { date: '2026-11-30', balanceCents: 0 })
    expect(view.items.some(i => i.label.includes('invoice'))).toBe(false)
    // The payment cannot be pulled off the invoice while the deposit leans on it.
    await expect(db.transaction(tx => removePayment(tx, payment!.id, userId))).rejects.toThrow(/matched to a bank transaction/)
    // Trust deposits never pay an invoice this way.
    const trustLine = (await db.select().from(bankTransactions).where(sql`${bankTransactions.description} = 'ZELLE TO DANA REYES' and ${bankTransactions.status} = 'new'`))[0]!
    await expect(db.transaction(tx => payInvoicesFromBank(tx, trustLine.id, { invoices: [{ invoiceId, amountCents: 1500 }], method: 'check' }, userId))).rejects.toThrow(/operating account/)
  })

  it('writes off what a short deposit leaves owing on an invoice, and takes it back on undo', async () => {
    await db.insert(timeEntries).values({ matterId, userId, rateCents: 30000, workedOn: '2026-11-14', minutes: 60, description: 'Review' })
    const invoiceId = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId }, userId)
      return (await issueInvoice(tx, draft.id, '2026-11-15')).id
    })
    const inv = async () => (await db.select().from(invoices).where(eq(invoices.id, invoiceId)))[0]!
    expect((await inv()).totalCents).toBe(30000)
    await db.transaction(tx => importBankFile(tx, checking, { fileName: 'w.csv', text: 'Details,Posting Date,Description,Amount,Type\nCREDIT,11/20/2026,WIRE IN SHORTPAY CO,285.00,WIRE_INCOMING\n', flip: false, preview: false }, userId))
    const dep = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })).find(l => l.description.includes('SHORTPAY'))!
    const pay = (writeOffCents: number | null, writeOffReason?: string) =>
      db.transaction(tx => payInvoicesFromBank(tx, dep.id, { invoices: [{ invoiceId, amountCents: 28500, writeOffCents }], method: 'wire', writeOffReason }, userId))

    // Only the whole rest can be written off this way.
    await expect(pay(1000)).rejects.toThrow(/left owing/)
    expect(await db.$count(payments, eq(payments.invoiceId, invoiceId))).toBe(0)

    const income = async () => (await accountTotals(db)).find(a => a.code === '4000')!.balanceCents
    const before = await income()
    const done = await pay(1500, 'Wire fee taken by the bank')
    expect(done.writtenOff).toMatchObject([{ invoiceId, amountCents: 1500 }])
    expect(await inv()).toMatchObject({ paidCents: 28500, creditedCents: 1500, totalCents: 28500, status: 'paid' })
    const [credit] = await db.select().from(invoiceCredits).where(eq(invoiceCredits.invoiceId, invoiceId))
    expect(credit).toMatchObject({ amountCents: 1500, creditedOn: '2026-11-20', reason: 'Wire fee taken by the bank', bankTransactionId: dep.id })
    // Cash basis: only the money that came in is income.
    expect(await income()).toBe(before + 28500)

    await db.transaction(tx => undoTxn(tx, dep.id, userId))
    expect(await inv()).toMatchObject({ paidCents: 0, creditedCents: 0, totalCents: 30000, status: 'issued' })
    expect(await db.$count(invoiceCredits, eq(invoiceCredits.invoiceId, invoiceId))).toBe(0)
    expect(await income()).toBe(before)

    // Without the write-off the rest stays owing.
    await pay(null)
    expect(await inv()).toMatchObject({ paidCents: 28500, creditedCents: 0, status: 'issued' })
  })
})
