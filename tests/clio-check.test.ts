/** Check against Clio, against a real Postgres database (TEST_DATABASE_URL). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { expenses, invoices, timeEntries, users } from '../server/db/schema'
import { applyImport, planImport, type ClioData } from '../server/utils/clioImport'
import { checkAgainstClio } from '../server/utils/clioCheck'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('check against Clio', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  const T = '2026-01-05T10:00:00Z'
  const time = (id: number, matterId: number, date: string, hours: number, extra: object = {}) =>
    ({ id, type: 'TimeEntry', date, quantity_in_hours: hours, price: 400, total: hours * 400, note: 'Work', billed: false, matter: { id: matterId }, user: { id: 7 }, updated_at: T, ...extra })
  const clio: ClioData = {
    notes: [],
    contacts: [
      { id: 101, type: 'Company', name: 'Halcyon Robotics, Inc.', updated_at: T },
      { id: 102, type: 'Company', name: 'Tern Coffee LLC', updated_at: T }
    ],
    matters: [
      { id: 501, display_number: '00001', description: 'HALCYON word mark', status: 'open', open_date: '2025-01-01', client: { id: 101 }, updated_at: T },
      { id: 502, display_number: '00002', description: 'TERN logo', status: 'open', open_date: '2025-06-01', client: { id: 102 }, updated_at: T }
    ],
    relationships: [],
    activities: [
      time(901, 501, '2025-03-10', 2, { billed: true, bill: { id: 801 } }),
      time(902, 501, '2026-02-10', 1.5, { billed: true, bill: { id: 802 } }),
      { id: 903, type: 'HardCostEntry', date: '2026-02-11', price: 350, total: 350, note: 'Filing fee', billed: true, matter: { id: 501 }, bill: { id: 802 }, updated_at: T },
      time(904, 502, '2026-11-20', 0.5),
      time(905, 502, '2026-11-21', 1, { non_billable: true }),
      time(906, 502, '2026-11-22', 2),
      { id: 907, type: 'HardCostEntry', date: '2026-11-23', price: 60, total: 60, note: 'Courier', billed: false, matter: { id: 502 }, updated_at: T }
    ],
    writtenOffIds: [906],
    bills: [
      { id: 801, number: '100', state: 'paid', issued_at: '2025-03-31', total: 800, paid: 800, balance: 0, client: { id: 101, name: 'Halcyon Robotics, Inc.' }, matters: [{ id: 501 }], updated_at: T },
      { id: 802, number: '101', state: 'awaiting_payment', issued_at: '2026-02-28', total: 950, paid: 200, balance: 650, client: { id: 101, name: 'Halcyon Robotics, Inc.' }, matters: [{ id: 501 }], updated_at: T },
      { id: 803, number: '102', state: 'void', issued_at: '2026-03-01', total: 100, paid: 0, balance: 0, client: { id: 102, name: 'Tern Coffee LLC' }, matters: [{ id: 502 }], updated_at: T },
      { id: 804, number: '103', state: 'draft', total: 200, client: { id: 102, name: 'Tern Coffee LLC' }, matters: [{ id: 502 }], updated_at: T }
    ],
    allocations: [
      { id: 701, amount: 800, date: '2025-04-15', bill: { id: 801 }, parent: { id: 1, type: 'Payment' } },
      { id: 702, amount: 200, date: '2026-03-15', bill: { id: 802 }, parent: { id: 2, type: 'Payment' } },
      { id: 703, amount: 100, date: '2026-04-01', bill: { id: 802 }, parent: { id: 3, type: 'CreditMemo' }, description: 'Courtesy' },
      { id: 704, amount: 50, date: '2026-03-16', bill: { id: 802 }, parent: { id: 4, type: 'Payment' }, voided_at: '2026-03-17T00:00:00Z' }
    ],
    users: [{ id: 7, name: 'Aric', rate: 400 }]
  }

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    await db.transaction(async tx => applyImport(tx, await planImport(tx, clio), userId))
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('matches right after a copy from Clio', async () => {
    const check = await checkAgainstClio(db, clio)
    const row = (key: string) => check.rows.find(r => r.key === key)
    expect(row('owed')).toMatchObject({ clio: 65000, app: 65000 })
    expect(row('unbilledTime')).toMatchObject({ clio: 20000, app: 20000 })
    expect(row('unbilledHours')).toMatchObject({ clio: 30, app: 30 })
    expect(row('unbilledExpenses')).toMatchObject({ clio: 6000, app: 6000 })
    expect(row('invoices')).toMatchObject({ clio: 2, app: 2 })
    expect(row('void')).toMatchObject({ clio: 1, app: 1 })
    expect(row('time')).toMatchObject({ clio: 5, app: 5 })
    expect(check.years).toEqual([
      { year: '2026', billed: [95000, 95000], collected: [20000, 20000], minutes: [300, 300], expenses: [41000, 41000] },
      { year: '2025', billed: [80000, 80000], collected: [80000, 80000], minutes: [120, 120], expenses: [0, 0] }
    ])
    expect(check.owing).toEqual({ same: 1, differ: [] })
    expect(check.unbilled).toEqual({ same: 1, differ: [] })
    expect(check.missingInvoices).toEqual([])
    expect(check.matches).toBe(true)
  })

  it('shows what changed in Clio since the copy, by client and by matter', async () => {
    const later: ClioData = {
      ...clio,
      activities: [...clio.activities!, time(908, 501, '2026-12-01', 1)],
      bills: [
        ...clio.bills!.map(b => b.id === 802 ? { ...b, paid: 400, balance: 450 } : b),
        { id: 805, number: '104', state: 'awaiting_payment', issued_at: '2026-12-02', total: 250, paid: 0, balance: 250, client: { id: 102, name: 'Tern Coffee LLC' }, matters: [{ id: 502 }], updated_at: T }
      ],
      allocations: [...clio.allocations!, { id: 705, amount: 200, date: '2026-12-03', bill: { id: 802 }, parent: { id: 5, type: 'Payment' } }]
    }
    const check = await checkAgainstClio(db, later)
    expect(check.matches).toBe(false)
    expect(check.rows.find(r => r.key === 'owed')).toMatchObject({ clio: 70000, app: 65000 })
    expect(check.owing.differ).toEqual([
      { name: 'Tern Coffee LLC', clio: 25000, app: 0 },
      { name: 'Halcyon Robotics, Inc.', clio: 45000, app: 65000 }
    ])
    expect(check.unbilled.differ).toEqual([{ name: '00001 · HALCYON word mark', clio: 40000, app: 0 }])
    expect(check.unbilled.same).toBe(1)
    expect(check.missingInvoices).toEqual([{ number: '104', client: 'Tern Coffee LLC', totalCents: 25000, state: 'awaiting_payment' }])
    expect(check.years[0]).toMatchObject({ year: '2026', billed: [120000, 95000], collected: [40000, 20000], minutes: [360, 300] })
  })

  it('shows records changed here and not in Clio', async () => {
    await db.update(timeEntries).set({ minutes: 60 }).where(eq(timeEntries.clioId, 904))
    await db.delete(expenses).where(eq(expenses.clioId, 907))
    const check = await checkAgainstClio(db, clio)
    expect(check.rows.find(r => r.key === 'unbilledTime')).toMatchObject({ clio: 20000, app: 40000 })
    expect(check.rows.find(r => r.key === 'expenses')).toMatchObject({ clio: 2, app: 1 })
    expect(check.unbilled.differ).toHaveLength(1)
    expect(check.unbilled.differ[0]).toMatchObject({ clio: 26000, app: 40000 })
  })

  it('leaves collected by year out when Clio will not send payments', async () => {
    const check = await checkAgainstClio(db, { ...clio, allocations: undefined })
    expect(check.years.every(y => y.collected === null)).toBe(true)
    expect(check.notes.join(' ')).toMatch(/collected by year cannot be compared/)
    expect(await db.$count(invoices)).toBe(3)
  })
})
