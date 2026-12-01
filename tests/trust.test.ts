/** Trust money and the books, against a real Postgres database (TEST_DATABASE_URL). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, invoices, journalEntries, journalLines, matterStatuses, matters, payments, timeEntries, trustTransactions, users } from '../server/db/schema'
import { createDraft, issueInvoice, recalcInvoice } from '../server/utils/billing'
import { accountBalances, firmToday, postEntry, recentEntries } from '../server/utils/ledger'
import { payInvoiceFromTrust, postPaymentEntry, recordTrust, removePayment, reverseTrust, trustBalance, trustBalances, trustEntries } from '../server/utils/trust'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('trust ledger', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let a: string
  let b: string
  let invoiceId: string
  const today = firmToday()
  const dep = (matterId: string, amountCents: number, date = '2026-11-02') =>
    db.transaction(tx => recordTrust(tx, { matterId, kind: 'deposit', date, amountCents, party: 'Halcyon Robotics', method: 'check', reference: '1042', memo: 'Advance for filing fees' }, userId))
  const pay = (matterId: string, amountCents: number, date = '2026-11-05') =>
    db.transaction(tx => recordTrust(tx, { matterId, kind: 'disbursement', date, amountCents, party: 'USPTO', method: 'ach', memo: 'Filing fee' }, userId))
  const balanceOf = async (key: string) => (await accountBalances(db)).find(x => x.systemKey === key)!.balanceCents

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const [client] = await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon Robotics, Inc.', companyName: 'Halcyon Robotics, Inc.' }).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const base = { clientId: client!.id, statusId: status!.id, openedOn: '2026-11-01', billingMode: 'hourly' as const, hourlyRateCents: 40000 }
    const ms = await db.insert(matters).values([{ ...base, number: '1', title: 'Opposition' }, { ...base, number: '2', title: 'Application' }]).returning()
    a = ms[0]!.id
    b = ms[1]!.id
    await db.insert(timeEntries).values({ matterId: a, userId, rateCents: 40000, workedOn: '2026-11-03', minutes: 60, description: 'Draft' })
    invoiceId = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId: a }, userId)
      return (await issueInvoice(tx, draft.id, '2026-11-10')).id
    })
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('keeps a separate balance for each matter and books both sides', async () => {
    await dep(a, 100000)
    await dep(b, 25000)
    await pay(a, 35000)
    expect(await trustBalance(db, a)).toBe(65000)
    expect(await trustBalance(db, b)).toBe(25000)
    expect(await balanceOf('trust_bank')).toBe(90000)
    expect(await balanceOf('client_trust_funds')).toBe(90000)
    const rows = await trustBalances(db)
    expect(rows.map(r => [r.matterTitle, r.balanceCents])).toEqual([['Application', 25000], ['Opposition', 65000]])
  })

  it('refuses to pay out more than the matter holds, even when another matter has money', async () => {
    await expect(pay(b, 25001)).rejects.toThrow(/holds \$250\.00/)
    expect(await trustBalance(db, b)).toBe(25000)
  })

  it('refuses a back-dated payment that would overdraw the matter on that day', async () => {
    // Matter B's only deposit is dated 2 November.
    await expect(pay(b, 10000, '2026-11-01')).rejects.toThrow(/below zero/)
    expect(await trustBalance(db, b)).toBe(25000)
    expect(await balanceOf('trust_bank')).toBe(90000)
  })

  it('refuses a future date', async () => {
    await expect(dep(a, 100, '2999-01-01')).rejects.toThrow(/future/)
  })

  it('the database itself refuses an overdraft, an edit and a delete', async () => {
    const [entry] = await db.select().from(trustTransactions).where(eq(trustTransactions.matterId, b)).limit(1)
    await expect(db.insert(trustTransactions).values({ matterId: b, clientId: entry!.clientId, kind: 'disbursement', date: today, amountCents: -99999, journalEntryId: entry!.journalEntryId })).rejects.toThrow()
    await expect(db.update(trustTransactions).set({ amountCents: 1 }).where(eq(trustTransactions.id, entry!.id))).rejects.toThrow()
    await expect(db.delete(trustTransactions).where(eq(trustTransactions.id, entry!.id))).rejects.toThrow()
    await expect(db.delete(journalLines).where(eq(journalLines.entryId, entry!.journalEntryId))).rejects.toThrow()
  })

  it('the database refuses a journal entry that does not balance', async () => {
    const accounts = await accountBalances(db)
    await expect(db.transaction(async (tx) => {
      const [e] = await tx.insert(journalEntries).values({ date: today, memo: 'lopsided', source: 'manual' }).returning()
      await tx.insert(journalLines).values([
        { entryId: e!.id, accountId: accounts[0]!.id, debitCents: 500 },
        { entryId: e!.id, accountId: accounts[1]!.id, creditCents: 400 }
      ])
    })).rejects.toThrow()
    await expect(db.transaction(tx => postEntry(tx, { date: today, memo: 'x', source: 'manual', userId, lines: [{ account: 'trust_bank', debitCents: 5 }, { account: 'fee_income', creditCents: 4 }] }))).rejects.toThrow(/balance/)
  })

  it('pays an invoice from trust: trust down, operating up, invoice paid', async () => {
    await expect(db.transaction(tx => payInvoiceFromTrust(tx, invoiceId, { receivedOn: '2026-11-12', amountCents: 70000 }, userId))).rejects.toThrow(/only \$650\.00/)
    await db.transaction(async (tx) => {
      await payInvoiceFromTrust(tx, invoiceId, { receivedOn: '2026-11-12', amountCents: 40000 }, userId)
      await recalcInvoice(tx, invoiceId)
    })
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, invoiceId))
    expect(inv!.status).toBe('paid')
    expect(await trustBalance(db, a)).toBe(25000)
    expect(await balanceOf('trust_bank')).toBe(50000)
    expect(await balanceOf('client_trust_funds')).toBe(50000)
    expect(await balanceOf('operating_bank')).toBe(40000)
    expect(await balanceOf('fee_income')).toBe(40000)
  })

  it('removing that payment returns the money to trust and reopens the invoice', async () => {
    const [p] = await db.select().from(payments).where(eq(payments.invoiceId, invoiceId))
    const [txn] = await db.select().from(trustTransactions).where(eq(trustTransactions.id, p!.trustTransactionId!))
    await expect(db.transaction(tx => reverseTrust(tx, txn!.id, 'oops', userId))).rejects.toThrow(/Remove the payment/)
    const { invoice } = await db.transaction(tx => removePayment(tx, p!.id, userId))
    expect(invoice.status).toBe('issued')
    expect(invoice.paidCents).toBe(0)
    expect(await trustBalance(db, a)).toBe(65000)
    expect(await balanceOf('operating_bank')).toBe(0)
    expect(await balanceOf('fee_income')).toBe(0)
    expect(await balanceOf('trust_bank')).toBe(90000)
  })

  it('an ordinary payment is booked and unbooked', async () => {
    const pid = await db.transaction(async (tx) => {
      const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId))
      const journalEntryId = await postPaymentEntry(tx, { date: '2026-11-15', amountCents: 15000, label: 'invoice 1001', matterId: inv!.matterId, clientId: inv!.clientId }, userId)
      const [p] = await tx.insert(payments).values({ invoiceId, receivedOn: '2026-11-15', amountCents: 15000, method: 'check', journalEntryId }).returning()
      await recalcInvoice(tx, invoiceId)
      return p!.id
    })
    expect(await balanceOf('operating_bank')).toBe(15000)
    await db.transaction(tx => removePayment(tx, pid, userId))
    expect(await balanceOf('operating_bank')).toBe(0)
    expect(await trustBalance(db, a)).toBe(65000)
  })

  it('reverses a mistaken entry once, keeping both rows, and not when the money is spent', async () => {
    const wrong = await dep(b, 5000, '2026-11-20')
    const undo = await db.transaction(tx => reverseTrust(tx, wrong.id, 'Entered on the wrong matter', userId))
    expect(undo.amountCents).toBe(-5000)
    expect(await trustBalance(db, b)).toBe(25000)
    await expect(db.transaction(tx => reverseTrust(tx, wrong.id, 'again', userId))).rejects.toThrow(/already/)
    await expect(db.transaction(tx => reverseTrust(tx, undo.id, 'undo the undo', userId))).rejects.toThrow(/cannot itself/)

    // Matter B's 250.00 deposit cannot be reversed after 200.00 of it has been paid out.
    await pay(b, 20000, '2026-11-21')
    const [first] = await db.select().from(trustTransactions).where(eq(trustTransactions.matterId, b)).orderBy(trustTransactions.date, trustTransactions.createdAt).limit(1)
    await expect(db.transaction(tx => reverseTrust(tx, first!.id, 'bounced', userId))).rejects.toThrow(/below zero/)
    expect(await trustBalance(db, b)).toBe(5000)
  })

  it('lists entries newest first with a running balance and reversal marks', async () => {
    const rows = await trustEntries(db, { matterId: b, limit: 50 })
    expect(rows[0]!.balanceCents).toBe(5000)
    expect(rows.at(-1)!.balanceCents).toBe(25000)
    expect(rows.filter(r => r.reversedById).length).toBe(1)
    expect(rows.filter(r => r.kind === 'reversal').length).toBe(1)
  })

  it('the books always balance and agree with the trust ledger', async () => {
    const accounts = await accountBalances(db)
    expect(accounts.reduce((n, x) => n + x.debitCents, 0)).toBe(accounts.reduce((n, x) => n + x.creditCents, 0))
    const held = (await trustBalances(db)).reduce((n, r) => n + r.balanceCents, 0)
    expect(held).toBe(70000)
    expect(await balanceOf('trust_bank')).toBe(held)
    expect(await balanceOf('client_trust_funds')).toBe(held)
    expect((await recentEntries(db)).every(e => e.lines.reduce((n, l) => n + l.debitCents - l.creditCents, 0) === 0)).toBe(true)
  })
})
