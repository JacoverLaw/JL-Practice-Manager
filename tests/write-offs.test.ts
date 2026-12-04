/**
 * Write-offs on issued invoices, and payments and credit notes copied from
 * Clio one by one, against a real Postgres database (TEST_DATABASE_URL).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, expenses, invoiceCredits, invoices, journalEntries, matterStatuses, matters, paymentLinks, payments, timeEntries, users } from '../server/db/schema'
import { createDraft, issueInvoice, loadInvoice, removeWriteOff, unbilledByMatter, writeOffInvoice } from '../server/utils/billing'
import { applyImport, planImport, readClio, type ClioData } from '../server/utils/clioImport'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('write-offs and Clio payments', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let matterId: string
  let invoiceId: string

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
    const [m] = await db.insert(matters).values({ number: '900', title: 'Made here', clientId: client!.id, statusId: status!.id, openedOn: '2026-11-01', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    matterId = m!.id
    await db.insert(timeEntries).values({ matterId, userId, workedOn: '2026-11-03', minutes: 150, description: 'Response to office action', rateCents: 40000 })
    invoiceId = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId }, userId)
      await issueInvoice(tx, draft.id, '2026-11-30')
      return draft.id
    })
  })
  afterAll(async () => {
    await db.$client.end()
  })

  const writeOff = (amountCents: number, reason = 'Courtesy reduction') =>
    db.transaction(tx => writeOffInvoice(tx, invoiceId, { amountCents, reason, date: '2026-12-04' }, userId))

  it('writes off part of an invoice without touching the books', async () => {
    const entriesBefore = await db.$count(journalEntries)
    const { invoice } = await writeOff(25000)
    // $1,000 billed, $250 written off: $750 is owed and the invoice stays open.
    expect(invoice).toMatchObject({ status: 'issued', subtotalCents: 100000, creditedCents: 25000, totalCents: 75000, paidCents: 0 })
    expect(await db.$count(journalEntries)).toBe(entriesBefore)
    const loaded = await loadInvoice(db, invoiceId)
    expect(loaded.credits.map(c => [c.amountCents, c.reason, c.creditedOn, c.clioId])).toEqual([[25000, 'Courtesy reduction', '2026-12-04', null]])
  })

  it('refuses more than the balance, and refuses while a payment link is open', async () => {
    await expect(writeOff(75001)).rejects.toThrow(/more than the balance/)
    const [link] = await db.insert(paymentLinks).values({ invoiceId, externalId: 'pl_1', url: 'https://pay.example/pl_1', amountCents: 75000 }).returning()
    await expect(writeOff(100)).rejects.toThrow(/payment link/)
    await db.delete(paymentLinks).where(eq(paymentLinks.id, link!.id))
  })

  it('can be taken back, and writing off the whole balance settles the invoice', async () => {
    const [credit] = await db.select().from(invoiceCredits).where(eq(invoiceCredits.invoiceId, invoiceId))
    const undone = await db.transaction(tx => removeWriteOff(tx, invoiceId, credit!.id))
    expect(undone.invoice).toMatchObject({ status: 'issued', creditedCents: 0, totalCents: 100000 })

    await db.insert(payments).values({ invoiceId, receivedOn: '2026-12-01', amountCents: 60000, method: 'check' })
    const { invoice } = await writeOff(40000, 'Client dispute settled')
    expect(invoice).toMatchObject({ status: 'paid', creditedCents: 40000, totalCents: 60000, paidCents: 60000 })
    await expect(writeOff(1)).rejects.toThrow(/Nothing is owed/)
  })

  const T = '2026-01-05T10:00:00Z'
  const clio: ClioData = {
    notes: [],
    contacts: [{ id: 101, type: 'Company', name: 'Brightline Beverage Co.', updated_at: T }],
    matters: [{ id: 501, description: 'BRIGHTLINE word mark', status: 'open', open_date: '2025-03-01', client: { id: 101 }, updated_at: T }],
    relationships: [],
    activities: [
      { id: 901, type: 'TimeEntry', date: '2025-03-04', quantity_in_hours: 2, price: 400, total: 800, note: 'Search', billed: false, matter: { id: 501 }, updated_at: T },
      { id: 902, type: 'TimeEntry', date: '2025-03-05', quantity_in_hours: 1, price: 400, total: 400, note: 'Call, written off', billed: false, matter: { id: 501 }, updated_at: T },
      { id: 911, type: 'ExpenseEntry', date: '2025-03-06', price: 35, total: 35, note: 'Courier, written off', billed: false, matter: { id: 501 }, updated_at: T }
    ],
    writtenOffIds: [902, 911],
    bills: [
      // Two payments, one from trust, and a write-off of the last $100.
      { id: 7001, number: '5001', state: 'paid', issued_at: '2025-04-01', due_at: '2025-05-01', paid_at: '2025-06-10T12:00:00Z', total: 1000, paid: 900, balance: 0, matters: [{ id: 501 }], updated_at: T },
      // Part paid: one payment, plus one that was voided.
      { id: 7002, number: '5002', state: 'awaiting_payment', issued_at: '2025-07-01', due_at: '2025-07-31', total: 500, paid: 200, balance: 300, matters: [{ id: 501 }], updated_at: T },
      // Clio's payments say more than its balance does, so one amount is shown.
      { id: 7003, number: '5003', state: 'awaiting_payment', issued_at: '2025-08-01', total: 400, balance: 300, matters: [{ id: 501 }], updated_at: T },
      // Paid, but Clio lists only part of it.
      { id: 7004, number: '5004', state: 'paid', issued_at: '2025-09-01', paid_at: '2025-09-20T12:00:00Z', total: 250, balance: 0, matters: [{ id: 501 }], updated_at: T }
    ],
    allocations: [
      { id: 3001, amount: 500, date: '2025-04-20', bill: { id: 7001 }, parent: { id: 1, type: 'Payment' }, source: { id: 1, name: 'Chase Operating', type: 'BankAccount' } },
      { id: 3002, amount: '400.0', date: '2025-05-15', description: 'Retainer applied', bill: { id: 7001 }, parent: { id: 2, type: 'Payment' }, source: { id: 2, name: 'Chase IOLTA Trust', type: 'BankAccount' } },
      { id: 3003, amount: 100, date: '2025-06-10', description: 'Write off', bill: { id: 7001 }, parent: { id: 9, type: 'CreditMemo' } },
      { id: 3004, amount: 200, date: '2025-07-20', bill: { id: 7002 }, parent: { id: 3, type: 'Payment' } },
      { id: 3005, amount: 300, date: '2025-07-21', voided_at: '2025-07-22T00:00:00Z', bill: { id: 7002 }, parent: { id: 4, type: 'Payment' } },
      { id: 3006, amount: 250, date: '2025-08-10', bill: { id: 7003 }, parent: { id: 5, type: 'Payment' } },
      { id: 3007, amount: 100, date: '2025-09-10', bill: { id: 7004 }, parent: { id: 6, type: 'Payment' } }
    ]
  }

  it('previews payments, credits and written-off entries', async () => {
    const plan = await planImport(db, clio)
    expect(plan.summary.invoices).toMatchObject({ create: 4, unpaid: 2, outstandingCents: 60000, paid: 2, payments: 6, credits: 1, creditCents: 10000, lumped: 1 })
    expect(plan.summary.writtenOff).toBe(2)
    // Written-off work is not counted as waiting to be billed.
    expect(plan.summary.time).toMatchObject({ create: 2, addUnbilledHours: 2, addUnbilledCents: 80000 })
    expect(plan.summary.expenses).toMatchObject({ create: 1, addUnbilledCents: 0 })
  })

  it('copies each payment and credit, and every balance matches Clio', async () => {
    const entriesBefore = await db.$count(journalEntries)
    await db.transaction(async tx => applyImport(tx, await planImport(tx, clio), userId))
    expect(await db.$count(journalEntries)).toBe(entriesBefore)

    const copied = await db.select().from(invoices).where(sql`${invoices.clioId} is not null`).orderBy(invoices.clioId)
    expect(copied.map(i => [i.number, i.status, i.totalCents + i.creditedCents, i.creditedCents, i.paidCents, i.totalCents - i.paidCents])).toEqual([
      ['5001', 'paid', 100000, 10000, 90000, 0],
      ['5002', 'issued', 50000, 0, 20000, 30000],
      ['5003', 'issued', 40000, 0, 10000, 30000],
      ['5004', 'paid', 25000, 0, 25000, 0]
    ])
    const paid = await db.select().from(payments).where(eq(payments.fromClio, true)).orderBy(payments.receivedOn, payments.amountCents)
    expect(paid.map(p => [p.clioId, p.receivedOn, p.amountCents, p.notes, p.journalEntryId])).toEqual([
      [3001, '2025-04-20', 50000, 'Paid in Clio', null],
      [3002, '2025-05-15', 40000, 'Paid from trust in Clio: Retainer applied', null],
      [3004, '2025-07-20', 20000, 'Paid in Clio', null],
      // 5004: the payment Clio lists, then the rest of what it shows as paid.
      [3007, '2025-09-10', 10000, 'Paid in Clio', null],
      [null, '2025-09-20', 15000, 'Paid or credited in Clio', null],
      // 5003: one amount, because the payments did not fit the balance.
      [null, '2026-01-05', 10000, 'Paid or credited in Clio', null]
    ])
    const credits = await db.select().from(invoiceCredits).where(sql`${invoiceCredits.clioId} is not null`)
    expect(credits.map(c => [c.clioId, c.creditedOn, c.amountCents, c.reason])).toEqual([[3003, '2025-06-10', 10000, 'Write off']])
  })

  it('keeps written-off work out of what is ready to bill', async () => {
    const [t902] = await db.select().from(timeEntries).where(eq(timeEntries.clioId, 902))
    const [e911] = await db.select().from(expenses).where(eq(expenses.clioId, 911))
    expect([t902!.writtenOff, t902!.billable, e911!.writtenOff, e911!.billable]).toEqual([true, false, true, false])
    const [m] = await db.select().from(matters).where(eq(matters.clioId, 501))
    const ready = (await unbilledByMatter(db)).find(r => r.matterId === m!.id)!
    expect([ready.minutes, ready.timeCents, ready.expenseCents]).toEqual([120, 80000, 0])
  })

  it('brings a later payment across without doubling the earlier ones', async () => {
    const later: ClioData = {
      ...clio,
      bills: clio.bills!.map(b => b.id === 7002 ? { ...b, state: 'paid', paid: 500, balance: 0, paid_at: '2026-02-01T10:00:00Z', updated_at: '2026-02-01T10:00:00Z' } : b),
      allocations: [...clio.allocations!, { id: 3008, amount: 300, date: '2026-02-01', bill: { id: 7002 }, parent: { id: 7, type: 'Payment' } }]
    }
    const plan = await planImport(db, later)
    expect(plan.summary.invoices).toMatchObject({ create: 0, update: 1, unchanged: 3 })
    await db.transaction(tx => applyImport(tx, plan, userId))
    const [inv] = await db.select().from(invoices).where(eq(invoices.clioId, 7002))
    expect(inv).toMatchObject({ status: 'paid', paidCents: 50000, totalCents: 50000 })
    const rows = await db.select().from(payments).where(eq(payments.invoiceId, inv!.id)).orderBy(payments.receivedOn)
    expect(rows.map(p => [p.clioId, p.amountCents])).toEqual([[3004, 20000], [3008, 30000]])
  })

  it('leaves an invoice alone once something is written off here', async () => {
    const [inv] = await db.select().from(invoices).where(eq(invoices.clioId, 7003))
    await db.transaction(tx => writeOffInvoice(tx, inv!.id, { amountCents: 5000, reason: 'Goodwill', date: '2026-12-04' }, userId))
    const plan = await planImport(db, { ...clio, bills: clio.bills!.map(b => b.id === 7003 ? { ...b, updated_at: '2026-06-01T00:00:00Z' } : b) })
    expect(plan.invoices.find(s => s.clioId === 7003)!.action).toBe('kept')
  })

  it('asks Clio for payments and written-off entries, and says what it could not get', async () => {
    const asked: { path: string, query: Record<string, string | number> }[] = []
    const get = async (path: string, query: Record<string, string | number> = {}) => {
      asked.push({ path, query })
      const fields = String(query.fields ?? '')
      if (path === '/bills.json') return { data: [{ id: 1, number: '1', state: 'paid', total: 10, balance: 0 }] }
      if (path === '/activities.json' && query.status === 'written_off') return { data: [{ id: 55 }] }
      if (path === '/activities.json') return { data: [{ id: 55, type: 'TimeEntry' }, { id: 56, type: 'TimeEntry' }] }
      if (path === '/allocations.json') {
        if (fields.includes('source{')) throw Object.assign(new Error('bad field'), { data: { clioStatus: 400 } })
        return { data: [{ id: 9, amount: 10, date: '2026-01-01', bill: { id: 1 }, parent: { id: 1, type: 'Payment' } }] }
      }
      return { data: [] }
    }
    const data = await readClio(get as any)
    expect(data.allocations).toHaveLength(1)
    expect(data.writtenOffIds).toEqual([55])
    expect(data.notes).toEqual(['Clio would not say which payments came from trust, so none are marked that way.'])
    expect(asked.filter(a => a.path === '/allocations.json')).toHaveLength(2)
  })
})
