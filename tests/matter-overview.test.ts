/** The matter page: its money figures and its timeline. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, expenses, matterNotes, matterStatuses, matters, payments, timeEntries, users } from '../server/db/schema'
import { createDraft, issueInvoice, recalcInvoice, unbilledByMatter } from '../server/utils/billing'
import { recordTrust } from '../server/utils/trust'
import { matterActivity, matterMoney } from '../server/utils/matterOverview'
import { MatterNoteInput, MatterNoteUpdate } from '../shared/practice'

describe('note input', () => {
  it('needs a body and a date', () => {
    expect(MatterNoteInput.safeParse({ notedOn: '2026-12-01', body: '  ' }).success).toBe(false)
    expect(MatterNoteInput.parse({ notedOn: '2026-12-01', body: ' Call with client ' })).toEqual({ notedOn: '2026-12-01', subject: '', body: 'Call with client', pinned: false })
  })
  it('leaves untouched fields alone on an edit', () => {
    expect(MatterNoteUpdate.parse({ pinned: true })).toEqual({ pinned: true })
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('matter overview', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let hourly: string
  let flat: string
  let quiet: string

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
    const base = { clientId: client!.id, statusId: status!.id, openedOn: '2026-09-01' }
    const ms = await db.insert(matters).values([
      { ...base, number: '0001', title: 'Opposition', billingMode: 'hourly', hourlyRateCents: 40000 },
      { ...base, number: '0002', title: 'One-class application', billingMode: 'flat_fee', flatFeeCents: 185000 },
      { ...base, number: '0003', title: 'Nothing yet', billingMode: 'hourly', hourlyRateCents: 40000 }
    ]).returning()
    hourly = ms[0]!.id
    flat = ms[1]!.id
    quiet = ms[2]!.id

    const t = { matterId: hourly, userId, rateCents: 40000 }
    await db.insert(timeEntries).values([
      { ...t, workedOn: '2026-09-10', minutes: 90, description: 'Drafted notice of opposition' },
      { ...t, workedOn: '2026-09-12', minutes: 30, description: 'Call with client' },
      { ...t, workedOn: '2026-09-05', minutes: 60, description: 'Billed in the old system', billedInClio: true },
      { ...t, workedOn: '2026-09-14', minutes: 18, description: 'Internal filing', billable: false }
    ])
    await db.insert(expenses).values({ matterId: hourly, userId, incurredOn: '2026-09-11', amountCents: 60000, description: 'TTAB filing fee', category: 'Court or TTAB fee' })

    // Bill everything through the 12th, then record more work after it.
    const inv = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId: hourly, through: '2026-09-12' }, userId)
      return await issueInvoice(tx, draft.id, '2026-09-15')
    })
    await db.transaction(async (tx) => {
      await tx.insert(payments).values({ invoiceId: inv.id, receivedOn: '2026-09-20', amountCents: 50000, method: 'check', reference: '1042', createdBy: userId })
      await recalcInvoice(tx, inv.id)
    })
    await db.insert(timeEntries).values({ ...t, workedOn: '2026-10-02', minutes: 120, description: 'Reviewed answer' })
    await db.insert(expenses).values({ matterId: hourly, userId, incurredOn: '2026-10-03', amountCents: 2500, description: 'Courier', billable: false })
    await db.transaction(tx => recordTrust(tx, { kind: 'deposit', matterId: hourly, date: '2026-10-05', amountCents: 100000, party: 'Halcyon Robotics, Inc.', memo: 'Retainer' }, userId))
    await db.insert(matterNotes).values({ matterId: hourly, userId, notedOn: '2026-10-06', subject: 'Strategy call', body: 'Client wants to settle.' })

    await db.insert(timeEntries).values({ matterId: flat, userId, workedOn: '2026-09-20', minutes: 60, description: 'Prepared application', rateCents: null })
  })
  afterAll(async () => {
    await db?.$client.end()
  })

  it('adds up the hourly matter', async () => {
    const m = (await matterMoney(db, hourly, '2026-11-01'))!
    // 120 minutes at $400 after the invoice; the non-billable courier is not ready to bill.
    expect(m.unbilled).toEqual({ minutes: 120, timeCents: 80000, expenseCents: 0, flatFeeCents: 0, totalCents: 80000, oldest: '2026-10-02' })
    // The invoice: 2.0h at $400 plus the $600 fee, less the $500 paid; it fell due 30 days after issue.
    expect(m.billed).toMatchObject({ count: 1, cents: 140000, collectedCents: 50000, lastInvoiced: '2026-09-15', lastPaid: '2026-09-20' })
    expect(m.outstanding).toMatchObject({ count: 1, cents: 90000, overdueCount: 1, overdueCents: 90000 })
    expect(m.trustCents).toBe(100000)
    expect(m.time).toEqual({ minutes: 318, billableMinutes: 300, billableCents: 200000, nonBillableMinutes: 18, nonBillableCents: 12000, lastWorked: '2026-10-02' })
    expect(m.expenses).toEqual({ count: 2, totalCents: 62500, billableCents: 60000 })
    expect(m.drafts).toEqual({ count: 0, totalCents: 0, latestId: null })
  })

  it('is not overdue before the due date', async () => {
    const m = (await matterMoney(db, hourly, '2026-09-16'))!
    expect(m.outstanding).toMatchObject({ cents: 90000, overdueCount: 0, overdueCents: 0 })
  })

  it('agrees with the billing screen about what is ready to bill', async () => {
    const ready = await unbilledByMatter(db)
    for (const id of [hourly, flat, quiet]) {
      const m = (await matterMoney(db, id, '2026-11-01'))!
      expect(m.unbilled.totalCents).toBe(ready.find(r => r.matterId === id)?.totalCents ?? 0)
    }
  })

  it('offers the flat fee, not the hours, on a flat-fee matter', async () => {
    const m = (await matterMoney(db, flat, '2026-11-01'))!
    expect(m.unbilled).toMatchObject({ minutes: 0, timeCents: 0, flatFeeCents: 185000, totalCents: 185000 })
    expect(m.time.minutes).toBe(60)
  })

  it('shows zeros for a matter with nothing on it, and nothing for one that does not exist', async () => {
    const m = (await matterMoney(db, quiet, '2026-11-01'))!
    expect(m.unbilled.totalCents).toBe(0)
    expect(m.time.lastWorked).toBeNull()
    expect(m.outstanding.oldestDue).toBeNull()
    expect(await matterMoney(db, '00000000-0000-4000-8000-000000000000', '2026-11-01')).toBeNull()
  })

  it('lists what happened, newest first', async () => {
    const { rows, more } = await matterActivity(db, hourly, { limit: 50 })
    expect(more).toBe(false)
    expect(rows.map(r => r.kind)).toEqual(['note', 'trust', 'expense', 'time', 'payment', 'invoice', 'time', 'time', 'expense', 'time', 'time', 'matter'])
    expect(rows[0]).toMatchObject({ title: 'Strategy call', detail: 'Client wants to settle.', who: 'Owner' })
    expect(rows[1]).toMatchObject({ title: 'Trust deposit', cents: 100000 })
    expect(rows[4]).toMatchObject({ date: '2026-09-20', cents: 50000, detail: 'Check · 1042' })
    expect(rows[4]!.invoiceId).toBe(rows[5]!.invoiceId)
    expect(rows.at(-1)).toMatchObject({ title: 'Matter opened', date: '2026-09-01' })
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.date >= rows[i]!.date).toBe(true)
  })

  it('filters by kind and pages', async () => {
    const money = await matterActivity(db, hourly, { kinds: ['invoice', 'payment'], limit: 50 })
    expect(money.rows.map(r => r.kind)).toEqual(['payment', 'invoice'])
    const first = await matterActivity(db, hourly, { limit: 5 })
    const second = await matterActivity(db, hourly, { limit: 5, offset: 5 })
    expect(first.more).toBe(true)
    expect(first.rows).toHaveLength(5)
    expect(new Set([...first.rows, ...second.rows].map(r => r.kind + r.id)).size).toBe(10)
  })
})
