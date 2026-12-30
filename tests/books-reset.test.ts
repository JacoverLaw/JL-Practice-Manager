/** Clearing the 2026 trial entries out of the books, against a real Postgres database (TEST_DATABASE_URL). */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { and, eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bankMatches, bankReconciliations, bankTransactions, billPayments, bills, contacts, invoices, journalEntries, journalLines, ledgerAccounts, matterStatuses, matters, payments, plaidAccounts, plaidItems, plaidTransactions, users } from '../server/db/schema'
import { createDraft, issueInvoice, loadInvoice, recalcInvoice } from '../server/utils/billing'
import { payBill, removeBillPayment } from '../server/utils/bills'
import { categorize, matchToBooks } from '../server/utils/bank'
import { applyFeed } from '../server/utils/plaid'
import { lockedThrough, postEntry, reverseEntry } from '../server/utils/ledger'
import { postPaymentEntry, recordTrust, removePayment } from '../server/utils/trust'
import { putSetting } from '../server/utils/settings'
import { loadWiseFeed, saveWiseFeed } from '../server/utils/wiseFeed'
import { booksResetPreview, clearOldBooks } from '../server/utils/booksReset'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('clearing the 2026 books', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let matterId: string
  let clientId: string
  let bankId: string
  let invoiceId: string
  let billId: string
  const acct: Record<string, string> = {}
  const clear = () => db.transaction(tx => clearOldBooks(tx))
  const entry = (date: string, memo = 'Test', a = 'operating_bank', b = 'fee_income') => db.transaction(tx => postEntry(tx, {
    date, memo, source: 'manual', userId, lines: [{ account: { id: acct[a]! }, debitCents: 5000 }, { account: { id: acct[b]! }, creditCents: 5000 }]
  }))
  const line = async (postedOn: string, amountCents: number, fingerprint: string) => (await db.insert(bankTransactions).values({ bankAccountId: bankId, postedOn, description: fingerprint, amountCents, fingerprint }).returning())[0]!
  const bankSide = async (entryId: string) => (await db.select().from(journalLines).where(and(eq(journalLines.entryId, entryId), eq(journalLines.accountId, acct.operating_bank!))))[0]!.id
  const dates = async () => (await db.select({ d: journalEntries.date }).from(journalEntries).orderBy(journalEntries.date)).map(r => r.d)

  beforeEach(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    userId = (await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning())[0]!.id
    for (const a of await db.select().from(ledgerAccounts)) acct[a.systemKey ?? a.code] = a.id
    bankId = (await db.select().from(bankAccounts).where(eq(bankAccounts.ledgerAccountId, acct.operating_bank!)))[0]!.id
    clientId = (await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon' }).returning())[0]!.id
    const vendorId = (await db.insert(contacts).values({ type: 'company', displayName: 'Vendor', isVendor: true }).returning())[0]!.id
    const [status] = await db.select().from(matterStatuses).limit(1)
    matterId = (await db.insert(matters).values({ clientId, statusId: status!.id, openedOn: '2026-11-01', number: 'M-1', title: 'Mark', billingMode: 'flat_fee', flatFeeCents: 100000 }).returning())[0]!.id

    // An invoice paid in December, matched to its deposit.
    invoiceId = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId }, userId)
      await issueInvoice(tx, draft.id, '2026-12-01')
      const journalEntryId = await postPaymentEntry(tx, { invoiceId: draft.id, date: '2026-12-05', amountCents: 100000, label: 'invoice', matterId, clientId }, userId)
      await tx.insert(payments).values({ invoiceId: draft.id, receivedOn: '2026-12-05', amountCents: 100000, method: 'check', journalEntryId })
      await recalcInvoice(tx, draft.id)
      return draft.id
    })
    const [p] = await db.select().from(payments)
    const deposit = await line('2026-12-07', 100000, 'plaid:t-dec')
    const lineId = await bankSide(p!.journalEntryId!)
    await db.transaction(tx => matchToBooks(tx, deposit.id, [lineId]))
    // A vendor bill paid in December that has not reached the bank.
    billId = (await db.insert(bills).values({ vendorId, billedOn: '2026-12-01', totalCents: 25000 }).returning())[0]!.id
    const expenseAccount = (await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, '6050')))[0]!.id
    await db.execute(sql`insert into bill_lines (bill_id, account_id, amount_cents) values (${billId}, ${expenseAccount}, 25000)`)
    await db.transaction(tx => payBill(tx, billId, { paidOn: '2026-12-20', amountCents: 25000, bankAccountId: bankId, reference: null } as any, userId))
    // A December charge entered from its bank line, and one nobody has looked at.
    const charge = await line('2026-12-10', -900, 'charge')
    await db.transaction(tx => categorize(tx, charge.id, { splits: [{ accountId: expenseAccount, amountCents: 900 }] }, userId))
    await line('2026-12-28', -700, 'waiting')
    await db.insert(bankReconciliations).values({ bankAccountId: bankId, statementDate: '2026-12-31', statementBalanceCents: 0, result: {} })
    // The bank feed.
    const [item] = await db.insert(plaidItems).values({ itemId: 'item-1', accessTokenEnc: 'x', institutionName: 'Chase' }).returning()
    await db.insert(plaidAccounts).values({ id: 'acct-1', itemId: item!.id, name: 'Operating', bankAccountId: bankId, startsOn: '2026-12-01' })
    await db.insert(plaidTransactions).values([
      { id: 't-dec', plaidAccountId: 'acct-1', date: '2026-12-07', description: 'DEPOSIT', amountCents: 100000, pending: false, bankTransactionId: deposit.id },
      { id: 't-jan', plaidAccountId: 'acct-1', date: '2027-01-04', description: 'CHARGE', amountCents: -9900, pending: false }
    ])
    await saveWiseFeed(db, { startsOn: '2026-12-11' })
  })
  afterEach(async () => {
    await db.$client.end()
  })

  it('says what would go, what is still on its way to the bank, and what is unreviewed, without changing anything', async () => {
    await entry('2027-01-01', 'Opening', 'operating_bank', 'opening_balances')
    const p = await booksResetPreview(db)
    expect(p).toMatchObject({ phrase: 'CLEAR 2026 BOOKS', cutoverDay: '2027-01-01', entries: 3, bankLines: 3, reconciliations: 1, unreviewed: 1, blockers: [] })
    expect(p.inTransit).toEqual([expect.objectContaining({ date: '2026-12-20', amountCents: -25000 })])
    expect(await db.$count(journalEntries)).toBe(4)
  })

  it('clears 2026 entries and bank lines, and keeps invoices, bills, their payments and everything dated 2027', async () => {
    const opening = await entry('2027-01-01', 'Opening', 'operating_bank', 'opening_balances')
    const jan = await line('2027-01-03', 4000, 'jan')
    await putSetting(db, 'books', { lockedThrough: '2026-12-31' })
    expect(await clear()).toMatchObject({ entries: 3, bankLines: 3, reconciliations: 1 })
    expect((await db.select().from(journalEntries)).map(e => e.id)).toEqual([opening])
    expect(await db.$count(journalLines)).toBe(2)
    expect((await db.select().from(bankTransactions)).map(t => t.id)).toEqual([jan.id])
    expect([await db.$count(bankMatches), await db.$count(bankReconciliations)]).toEqual([0, 0])
    expect((await loadInvoice(db, invoiceId)).invoice).toMatchObject({ status: 'paid', paidCents: 100000 })
    expect((await db.select().from(payments))[0]).toMatchObject({ amountCents: 100000, journalEntryId: null, bankTransactionId: null })
    expect((await db.select().from(bills))[0]).toMatchObject({ status: 'paid', paidCents: 25000 })
    expect((await db.select().from(billPayments))[0]).toMatchObject({ amountCents: 25000, journalEntryId: null })
    // A period already closed stays closed.
    expect(await lockedThrough(db)).toBe('2026-12-31')
    // Running it again finds nothing.
    expect(await clear()).toMatchObject({ entries: 0, bankLines: 0, reconciliations: 0 })
  })

  it('keeps 2026 lines from coming back through the bank feeds', async () => {
    await clear()
    expect((await db.select().from(plaidAccounts))[0]!.startsOn).toBe('2027-01-01')
    expect((await loadWiseFeed(db)).startsOn).toBe('2027-01-01')
    await db.transaction(tx => applyFeed(tx))
    expect((await db.select().from(bankTransactions)).map(t => t.postedOn)).toEqual(['2027-01-04'])
  })

  it('never moves a feed that already starts later', async () => {
    await db.update(plaidAccounts).set({ startsOn: '2027-02-01' })
    await saveWiseFeed(db, { startsOn: '2027-02-01' })
    await clear()
    expect((await db.select().from(plaidAccounts))[0]!.startsOn).toBe('2027-02-01')
    expect((await loadWiseFeed(db)).startsOn).toBe('2027-02-01')
  })

  it('takes an entry and its reversal together, whichever side of the new year each is on', async () => {
    const dec = await entry('2026-12-15')
    await db.transaction(tx => reverseEntry(tx, dec, { date: '2027-01-02', memo: 'Undone', userId }))
    const jan = await entry('2027-01-05')
    await db.transaction(tx => reverseEntry(tx, jan, { date: '2026-12-31', memo: 'Undone', userId }))
    await entry('2027-01-06')
    await clear()
    expect(await dates()).toEqual(['2027-01-06'])
  })

  it('leaves the books guarded, and lets a kept payment be removed', async () => {
    await clear()
    await entry('2027-01-01')
    await expect(db.delete(journalEntries)).rejects.toThrow()
    await expect(db.delete(journalLines)).rejects.toThrow()
    const [p] = await db.select().from(payments)
    const [b] = await db.select().from(billPayments)
    await db.transaction(tx => removePayment(tx, p!.id, userId))
    await db.transaction(tx => removeBillPayment(tx, b!.id, userId))
    expect((await db.select().from(invoices))[0]!.paidCents).toBe(0)
    expect((await db.select().from(bills))[0]).toMatchObject({ status: 'open', paidCents: 0 })
    expect(await dates()).toEqual(['2027-01-01'])
  })

  const refused = async (why: RegExp) => {
    expect((await booksResetPreview(db)).blockers).toEqual([expect.stringMatching(why)])
    const before = await db.$count(journalEntries)
    await expect(clear()).rejects.toThrow(why)
    expect(await db.$count(journalEntries)).toBe(before)
  }

  it('refuses when client trust money was recorded in 2026', async () => {
    await db.transaction(tx => recordTrust(tx, { matterId, kind: 'deposit', date: '2026-12-02', amountCents: 5000, party: 'Halcyon', method: 'check', memo: '' }, userId))
    await refused(/trust/)
  })

  it('refuses when a 2027 bank line is matched to a 2026 entry', async () => {
    const [bp] = await db.select().from(billPayments)
    const jan = await line('2027-01-02', -25000, 'jan')
    const side = await bankSide(bp!.journalEntryId!)
    await db.transaction(tx => matchToBooks(tx, jan.id, [side]))
    await refused(/matched/)
  })

  it('refuses once a 2027 period is closed or reconciled', async () => {
    await putSetting(db, 'books', { lockedThrough: '2027-01-31' })
    await refused(/closed through/)
    await putSetting(db, 'books', { lockedThrough: null })
    await db.insert(bankReconciliations).values({ bankAccountId: bankId, statementDate: '2027-01-31', statementBalanceCents: 0, result: {} })
    await refused(/reconciled/)
  })
})
