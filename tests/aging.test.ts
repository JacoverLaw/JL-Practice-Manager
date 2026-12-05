/**
 * Receivables and payables aging, and the S-corp accounts added to the chart,
 * against a real Postgres database (TEST_DATABASE_URL).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bills, billPayments, contacts, invoiceCredits, invoices, journalEntries, ledgerAccounts, matterStatuses, matters, payments, timeEntries, users } from '../server/db/schema'
import { createDraft, issueInvoice } from '../server/utils/billing'
import { bucketFor, daysPastDue, payablesAging, receivablesAging } from '../server/utils/aging'
import { postEntry } from '../server/utils/ledger'
import { cutoverStatus } from '../server/utils/cutover'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

describe('aging buckets', () => {
  it('counts days past due and sorts them into buckets', () => {
    expect(daysPastDue('2026-11-30', '2026-12-01')).toBe(1)
    expect(daysPastDue('2026-12-31', '2027-03-01')).toBe(60)
    expect(bucketFor(0)).toBe('current')
    expect(bucketFor(-5)).toBe('current')
    expect(bucketFor(1)).toBe('d1to30')
    expect(bucketFor(30)).toBe('d1to30')
    expect(bucketFor(31)).toBe('d31to60')
    expect(bucketFor(61)).toBe('d61to90')
    expect(bucketFor(91)).toBe('over90')
  })
})

suite('receivables, payables and the S-corp accounts', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let clientId: string
  let vendorId: string
  const invoiceIds: string[] = []

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const [client] = await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon Robotics, Inc.', companyName: 'Halcyon Robotics, Inc.' }).returning()
    clientId = client!.id
    const [vendor] = await db.insert(contacts).values({ type: 'company', displayName: 'CompuMark', companyName: 'CompuMark', isVendor: true }).returning()
    vendorId = vendor!.id
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [m] = await db.insert(matters).values({ number: '2026-0001', title: 'HALCYON trademark', clientId, statusId: status!.id, openedOn: '2026-09-01', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    // Two invoices: $1,000 issued Sep 30 due Oct 30, and $400 issued Nov 30 due Dec 30.
    for (const [worked, minutes, issued, due] of [['2026-09-10', 150, '2026-09-30', '2026-10-30'], ['2026-11-10', 60, '2026-11-30', '2026-12-30']] as const) {
      await db.insert(timeEntries).values({ matterId: m!.id, userId, workedOn: worked, minutes, description: 'Work', rateCents: 40000 })
      const id = await db.transaction(async (tx) => {
        const draft = await createDraft(tx, { matterId: m!.id }, userId)
        await issueInvoice(tx, draft.id, issued)
        return draft.id
      })
      await db.update(invoices).set({ issuedOn: issued, dueOn: due }).where(eq(invoices.id, id))
      invoiceIds.push(id)
    }
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('adds the S-corp accounts and renames equity to Capital stock', async () => {
    const all = await db.select().from(ledgerAccounts)
    const byCode = Object.fromEntries(all.map(a => [a.code, a]))
    expect(byCode['3000']?.name).toBe('Capital stock')
    expect(byCode['3800']).toMatchObject({ name: 'Retained earnings', type: 'equity', systemKey: 'retained_earnings' })
    expect(byCode['2250']).toMatchObject({ name: 'Retirement contributions payable', type: 'liability' })
    expect(byCode['6495']?.name).toBe('Retirement plan contributions')
    expect(byCode['6475']?.name).toBe('Officer health insurance')
    expect(byCode['1500']?.type).toBe('asset')
    expect(byCode['1590']?.name).toBe('Accumulated depreciation')
    expect(byCode['6800']?.name).toBe('Depreciation')
  })

  it('ages unpaid invoices by days past due', async () => {
    const ar = await receivablesAging(db, '2026-12-15')
    expect(ar.owedCents).toBe(140000)
    expect(ar.buckets).toMatchObject({ current: 40000, d31to60: 100000 })
    expect(ar.groups).toHaveLength(1)
    expect(ar.groups[0]!.name).toBe('Halcyon Robotics, Inc.')
    expect(ar.groups[0]!.items.map(i => [i.daysLate, i.bucket])).toEqual([[46, 'd31to60'], [-15, 'current']])
  })

  it('leaves out invoices issued after the day, and adds back later payments and write-offs', async () => {
    const [first, second] = invoiceIds as [string, string]
    await db.insert(payments).values({ invoiceId: first, receivedOn: '2026-12-20', amountCents: 30000, method: 'check' })
    // A write-off reduces the invoice total itself, so the report adds it back for days before it.
    await db.insert(invoiceCredits).values({ invoiceId: first, creditedOn: '2026-12-21', amountCents: 10000, reason: 'Courtesy' })
    await db.update(invoices).set({ totalCents: 90000, creditedCents: 10000, paidCents: 30000 }).where(eq(invoices.id, first))

    const before = await receivablesAging(db, '2026-11-15')
    expect(before.owedCents).toBe(100000) // the second invoice was not issued yet
    const mid = await receivablesAging(db, '2026-12-15')
    expect(mid.owedCents).toBe(140000) // payment and write-off came later
    const after = await receivablesAging(db, '2026-12-31')
    expect(after.owedCents).toBe(60000 + 40000)
    expect(after.buckets.d1to30).toBe(40000)

    await db.insert(payments).values({ invoiceId: second, receivedOn: '2026-12-22', amountCents: 40000, method: 'check' })
    await db.update(invoices).set({ paidCents: 40000, status: 'paid' }).where(eq(invoices.id, second))
    expect((await receivablesAging(db, '2026-12-31')).owedCents).toBe(60000)
    expect((await receivablesAging(db, '2026-12-21')).owedCents).toBe(100000)
  })

  it('ages unpaid bills, leaving out voided ones and adding back later payments', async () => {
    const [b1] = await db.insert(bills).values({ vendorId, number: 'CM-1', billedOn: '2026-10-01', dueOn: '2026-10-31', totalCents: 50000 }).returning()
    await db.insert(bills).values({ vendorId, number: 'CM-2', billedOn: '2026-11-01', totalCents: 20000, status: 'void' })
    await db.insert(bills).values({ vendorId, number: 'CM-3', billedOn: '2026-12-01', totalCents: 12500, markedPaidOn: '2026-12-02' })
    const entryId = await db.transaction(tx => postEntry(tx, { date: '2026-12-10', memo: 'Pay CM-1', source: 'bill', userId, lines: [
      { account: 'client_costs_paid', debitCents: 50000 }, { account: 'operating_bank', creditCents: 50000 }
    ] }))
    await db.insert(billPayments).values({ billId: b1!.id, paidOn: '2026-12-10', amountCents: 50000, journalEntryId: entryId })
    await db.update(bills).set({ paidCents: 50000, status: 'paid' }).where(eq(bills.id, b1!.id))

    const nov = await payablesAging(db, '2026-11-30')
    expect(nov.owedCents).toBe(50000)
    expect(nov.buckets.d1to30).toBe(50000)
    const dec = await payablesAging(db, '2026-12-15')
    expect(dec.owedCents).toBe(12500)
    expect(dec.groups[0]!.items[0]).toMatchObject({ number: 'CM-3', bucket: 'd1to30', markedPaidOn: '2026-12-02' })
  })

  it('counts an opening entry that balances against Retained earnings as the opening balances', async () => {
    const [capital] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, '3000'))
    await db.transaction(tx => postEntry(tx, { date: '2027-01-01', memo: 'Opening balances', source: 'manual', userId, lines: [
      { account: 'operating_bank', debitCents: 101000 },
      { account: 'retained_earnings', creditCents: 100000 },
      { account: { id: capital!.id }, creditCents: 1000 }
    ] }))
    const status = await cutoverStatus(db)
    expect(status.opening).toMatchObject({ date: '2027-01-01', done: true })
    expect(await db.$count(journalEntries)).toBeGreaterThan(0)
  })
})
