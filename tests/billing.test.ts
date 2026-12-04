/** Invoices are built and changed against a real Postgres database (TEST_DATABASE_URL). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, expenses, invoiceLines, invoices, matterStatuses, matters, payments, timeEntries, users } from '../server/db/schema'
import { createDraft, deleteDraft, issueInvoice, loadInvoice, recalcInvoice, removeLine, unbilledByMatter, updateLine, voidInvoice } from '../server/utils/billing'
import { addDays, invoiceState, invoiceTotals } from '../shared/billing'

describe('invoice arithmetic', () => {
  it('never discounts below zero', () => {
    expect(invoiceTotals([10000, 2500], 1500)).toEqual({ subtotalCents: 12500, discountCents: 1500, creditedCents: 0, totalCents: 11000 })
    expect(invoiceTotals([10000], 99999)).toEqual({ subtotalCents: 10000, discountCents: 10000, creditedCents: 0, totalCents: 0 })
    expect(invoiceTotals([5000, -8000], 0)).toEqual({ subtotalCents: -3000, discountCents: 0, creditedCents: 0, totalCents: 0 })
    // A write-off after issue comes off the total, and never takes it below zero.
    expect(invoiceTotals([10000], 1000, 2500)).toEqual({ subtotalCents: 10000, discountCents: 1000, creditedCents: 2500, totalCents: 6500 })
    expect(invoiceTotals([10000], 0, 99999)).toMatchObject({ creditedCents: 10000, totalCents: 0 })
  })
  it('adds days across a month end', () => {
    expect(addDays('2026-12-15', 30)).toBe('2027-01-14')
  })
  it('describes where an invoice stands', () => {
    const base = { dueOn: '2026-12-31', totalCents: 1000, paidCents: 0 }
    expect(invoiceState({ ...base, status: 'issued' }, '2026-12-15').label).toBe('Sent')
    expect(invoiceState({ ...base, status: 'issued', paidCents: 400 }, '2026-12-15').label).toBe('Part paid')
    expect(invoiceState({ ...base, status: 'issued' }, '2027-01-02').label).toBe('Overdue')
    expect(invoiceState({ ...base, status: 'paid', paidCents: 1000 }, '2027-01-02').label).toBe('Paid')
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('invoices', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let hourly: string
  let flat: string
  let fromClio: string
  const time: Record<string, string> = {}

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
    const base = { clientId: client!.id, statusId: status!.id, openedOn: '2026-11-01' }
    const ms = await db.insert(matters).values([
      { ...base, number: '2026-0001', title: 'Opposition', billingMode: 'hourly', hourlyRateCents: 45000 },
      { ...base, number: '2026-0002', title: 'One-class application', billingMode: 'flat_fee', flatFeeCents: 185000 },
      { ...base, number: '00012', title: 'Old Clio flat fee', billingMode: 'flat_fee', flatFeeCents: 100000, clioId: 77 }
    ]).returning()
    hourly = ms[0]!.id
    flat = ms[1]!.id
    fromClio = ms[2]!.id

    const t = { matterId: hourly, userId, rateCents: 45000 }
    const rows = await db.insert(timeEntries).values([
      { ...t, workedOn: '2026-11-03', minutes: 90, description: 'Draft notice of opposition' },
      { ...t, workedOn: '2026-11-10', minutes: 30, description: 'Call with client' },
      { ...t, workedOn: '2026-11-11', minutes: 60, description: 'Internal', billable: false },
      { ...t, workedOn: '2026-10-01', minutes: 120, description: 'Billed long ago', billedInClio: true, clioId: 1 },
      { ...t, workedOn: '2026-12-01', minutes: 12, description: 'Later email' },
      { matterId: flat, userId, workedOn: '2026-11-05', minutes: 60, description: 'Flat fee work', rateCents: null }
    ]).returning()
    for (const r of rows) time[r.description] = r.id
    await db.insert(expenses).values([
      { matterId: hourly, userId, incurredOn: '2026-11-04', amountCents: 60000, description: 'TTAB filing fee' },
      { matterId: hourly, userId, incurredOn: '2026-11-04', amountCents: 999, description: 'Coffee', billable: false },
      { matterId: flat, userId, incurredOn: '2026-11-06', amountCents: 35000, description: 'USPTO filing fee' }
    ])
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('lists what is ready to bill, leaving out non-billable and Clio-billed work', async () => {
    const rows = await unbilledByMatter(db)
    expect(rows.map(r => [r.number, r.minutes, r.timeCents, r.expenseCents, r.flatFeeCents, r.totalCents])).toEqual([
      ['2026-0002', 0, 0, 35000, 185000, 220000],
      ['2026-0001', 132, 99000, 60000, 0, 159000]
    ])
    expect(rows.find(r => r.matterId === fromClio)).toBeUndefined()
  })

  let draftId: string
  it('starts a draft with work up to a date, and only one draft per matter', async () => {
    const inv = await db.transaction(tx => createDraft(tx, { matterId: hourly, through: '2026-11-30' }, userId))
    draftId = inv.id
    expect(inv).toMatchObject({ status: 'draft', number: null, subtotalCents: 150000, totalCents: 150000 })
    const { lines } = await loadInvoice(db, inv.id)
    expect(lines.map(l => [l.kind, l.description, l.amountCents])).toEqual([
      ['time', 'Draft notice of opposition', 67500],
      ['time', 'Call with client', 22500],
      ['expense', 'TTAB filing fee', 60000]
    ])
    await expect(db.transaction(tx => createDraft(tx, { matterId: hourly }, userId))).rejects.toThrow(/already has a draft/)
    expect((await unbilledByMatter(db)).find(r => r.matterId === hourly)).toMatchObject({ minutes: 12, expenseCents: 0, draftId })
  })

  it('editing a draft line changes the time entry behind it', async () => {
    const { lines } = await loadInvoice(db, draftId)
    const call = lines.find(l => l.description === 'Call with client')!
    const inv = await db.transaction(tx => updateLine(tx, draftId, call.id, { minutes: 60, description: 'Call with client re strategy' }))
    expect(inv.subtotalCents).toBe(172500)
    const [entry] = await db.select().from(timeEntries).where(eq(timeEntries.id, time['Call with client']!))
    expect(entry).toMatchObject({ minutes: 60, description: 'Call with client re strategy', invoiceId: draftId })
  })

  it('taking a line off returns the work to unbilled, and a discount lowers the total', async () => {
    const { lines } = await loadInvoice(db, draftId)
    const fee = lines.find(l => l.kind === 'expense')!
    await db.transaction(tx => removeLine(tx, draftId, fee.id))
    expect((await unbilledByMatter(db)).find(r => r.matterId === hourly)!.expenseCents).toBe(60000)
    await db.update(invoices).set({ discountCents: 12500, discountNote: 'Courtesy discount' }).where(eq(invoices.id, draftId))
    const inv = await db.transaction(tx => recalcInvoice(tx, draftId))
    expect(inv).toMatchObject({ subtotalCents: 112500, discountCents: 12500, totalCents: 100000 })
  })

  it('issues with the next number and then refuses edits', async () => {
    const inv = await db.transaction(tx => issueInvoice(tx, draftId, '2026-12-01'))
    expect(inv).toMatchObject({ status: 'issued', number: '1001', issuedOn: '2026-12-01', dueOn: '2026-12-31' })
    const { lines } = await loadInvoice(db, draftId)
    await expect(db.transaction(tx => updateLine(tx, draftId, lines[0]!.id, { minutes: 6 }))).rejects.toThrow(/issued/)
    await expect(db.transaction(tx => deleteDraft(tx, draftId))).rejects.toThrow(/issued/)
  })

  it('tracks payments and marks the invoice paid', async () => {
    await db.insert(payments).values({ invoiceId: draftId, receivedOn: '2026-12-05', amountCents: 40000, method: 'check', reference: '2291' })
    expect(await db.transaction(tx => recalcInvoice(tx, draftId))).toMatchObject({ status: 'issued', paidCents: 40000 })
    await expect(db.transaction(tx => voidInvoice(tx, draftId, 'Mistake'))).rejects.toThrow(/Payments/)
    await db.insert(payments).values({ invoiceId: draftId, receivedOn: '2026-12-09', amountCents: 60000, method: 'ach' })
    expect(await db.transaction(tx => recalcInvoice(tx, draftId))).toMatchObject({ status: 'paid', paidCents: 100000 })
  })

  it('bills a flat fee once, without the time, and voiding frees the work again', async () => {
    const first = await db.transaction(tx => createDraft(tx, { matterId: flat }, userId))
    const { lines } = await loadInvoice(db, first.id)
    expect(lines.map(l => [l.kind, l.amountCents])).toEqual([['flat_fee', 185000], ['expense', 35000]])
    const issued = await db.transaction(tx => issueInvoice(tx, first.id, '2026-12-02'))
    expect(issued.number).toBe('1002')
    expect((await unbilledByMatter(db)).find(r => r.matterId === flat)).toBeUndefined()

    await db.transaction(tx => voidInvoice(tx, first.id, 'Wrong client address'))
    expect((await unbilledByMatter(db)).find(r => r.matterId === flat)).toMatchObject({ flatFeeCents: 185000, expenseCents: 35000 })
    const again = await db.transaction(tx => createDraft(tx, { matterId: flat }, userId))
    expect((await db.transaction(tx => issueInvoice(tx, again.id, '2026-12-03'))).number).toBe('1003')
    expect(await db.$count(invoiceLines, eq(invoiceLines.invoiceId, first.id))).toBe(2)
  })

  it('has nothing to bill on a matter that was billed in Clio', async () => {
    await expect(db.transaction(tx => createDraft(tx, { matterId: fromClio }, userId))).rejects.toThrow(/nothing unbilled/)
  })
})
