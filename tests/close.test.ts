/** Closing the loop: reconciling a bank account against its statement, and closing a period. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bankTransactions, ledgerAccounts, users } from '../server/db/schema'
import { postManualEntry, reverseManualEntry } from '../server/utils/accounting'
import { categorize, completeBankReconciliation, ignoreTxn, importBankFile, listBankReconciliations, listBankTransactions, matchToBooks, reconcileBank, undoTxn } from '../server/utils/bank'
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
