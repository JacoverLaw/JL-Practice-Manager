/** Hourly rates copied from Clio, against a real Postgres database (TEST_DATABASE_URL). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { matters, users } from '../server/db/schema'
import { applyImport, planImport, readClio, type ClioData } from '../server/utils/clioImport'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('hourly rates from Clio', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  const T = '2026-01-05T10:00:00Z'
  const matter = (id: number, extra: object = {}) => ({ id, description: `Matter ${id}`, status: 'open', open_date: '2025-01-01', client: { id: 101 }, updated_at: T, ...extra })
  const time = (id: number, matterId: number, date: string, price: number, extra: object = {}) =>
    ({ id, type: 'TimeEntry', date, quantity_in_hours: 1, price, total: price, note: 'Work', billed: true, matter: { id: matterId }, user: { id: 7 }, updated_at: T, ...extra })
  const clio: ClioData = {
    notes: [],
    contacts: [{ id: 101, type: 'Company', name: 'Halcyon Robotics, Inc.', updated_at: T }],
    matters: [
      // Its own agreed rate wins over what its time was billed at.
      matter(501, { custom_rate: { type: 'HourlyRate', rates: [{ rate: 350, user: { id: 7 } }] } }),
      // No agreed rate: the latest time entry's rate, not the earlier one.
      matter(502),
      // No time at all: the usual rate of whoever keeps most of the time.
      matter(503),
      // Flat fee: the agreed fee comes across; a flat-rate entry never sets an hourly rate.
      matter(504, { billing_method: 'flat', custom_rate: { type: 'FlatRate', rates: [{ rate: 1850 }] } })
    ],
    relationships: [],
    activities: [
      time(901, 501, '2026-10-01', 425),
      time(902, 502, '2025-02-01', 400),
      time(903, 502, '2026-11-15', 450),
      time(904, 504, '2026-03-01', 1850, { flat_rate: true, quantity_in_hours: 0 })
    ],
    users: [{ id: 7, name: 'Aric', rate: 475, enabled: true }, { id: 8, name: 'Former clerk', rate: 150, enabled: true }]
  }
  const rates = async () => (await db.select().from(matters).orderBy(matters.clioId)).map(m => [m.clioId, m.hourlyRateCents, m.flatFeeCents])

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('fills rates on matters copied before rates were, without any other change in Clio', async () => {
    // First copy as the app did before: no rates known.
    const bare: ClioData = { ...clio, matters: clio.matters.map(({ custom_rate: _c, ...m }: any) => m), activities: [], users: undefined }
    await db.transaction(async tx => applyImport(tx, await planImport(tx, bare), userId))
    expect((await rates()).map(r => r[1])).toEqual([null, null, null, null])

    const plan = await planImport(db, clio)
    expect(plan.summary.matters).toMatchObject({ create: 0, unchanged: 4, rates: { matter: 1, time: 1, usual: 2, none: 0 } })
    await db.transaction(tx => applyImport(tx, plan, userId))
    expect(await rates()).toEqual([[501, 35000, null], [502, 45000, null], [503, 47500, null], [504, 47500, 185000]])
  })

  it('never overwrites a rate set here', async () => {
    await db.update(matters).set({ hourlyRateCents: 50000 }).where(eq(matters.clioId, 502))
    const later: ClioData = { ...clio, matters: clio.matters.map(m => m.id === 502 ? { ...m, updated_at: '2026-06-01T00:00:00Z' } : m) }
    const plan = await planImport(db, later)
    expect(plan.summary.matters.rates).toEqual({ matter: 0, time: 0, usual: 0, none: 0 })
    await db.transaction(tx => applyImport(tx, plan, userId))
    expect((await rates())[1]).toEqual([502, 50000, null])
  })

  it('says so when a matter has no rate anywhere in Clio', async () => {
    const plan = await planImport(db, { ...clio, users: [], matters: [...clio.matters, matter(505)] })
    expect(plan.matters.find(s => s.clioId === 505)).toMatchObject({ hourlyRateCents: null, rateFrom: null, fillsRate: false })
    expect(plan.summary.matters.rates).toMatchObject({ none: 1 })
  })

  it('asks Clio for matter rates and usual rates, and falls back when it will not send them', async () => {
    const asked: string[] = []
    let refuse = true
    const get = async (path: string, query: Record<string, string | number> = {}) => {
      const fields = String(query.fields ?? '')
      if (path === '/matters.json') {
        asked.push(fields)
        if (fields.includes('custom_rate') && refuse) throw Object.assign(new Error('bad field'), { data: { clioStatus: 400 } })
        return { data: [{ id: 1, description: 'M', client: { id: 2 } }] }
      }
      if (path === '/users.json') return { data: [{ id: 7, name: 'Aric', rate: 475 }] }
      return { data: [] }
    }
    const data = await readClio(get as any)
    expect(data.users).toEqual([{ id: 7, name: 'Aric', rate: 475 }])
    expect(data.notes[0]).toMatch(/rate agreed for each matter/)
    expect(data.notes).toHaveLength(1)

    // Clio rejects fields picked two levels down, so the rates are asked for whole.
    expect(asked[0]).toContain('custom_rate{type,rates}')
    expect(asked.join(' ')).not.toContain('rates{')
    refuse = false
    expect((await readClio(get as any)).notes).toEqual([])
  })
})
