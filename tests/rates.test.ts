/** The hourly rate in force: a matter's own, its client's, then the standard. Against a real Postgres database (TEST_DATABASE_URL). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, matters, matterStatuses } from '../server/db/schema'
import { STANDARD_RATE, clearMatterRates, effectiveRateSql, matterRate, rateSourceSql } from '../server/utils/rates'
import { defaultRateCents } from '../server/utils/time'
import { putSetting } from '../server/utils/settings'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('billing rates', () => {
  let db: ReturnType<typeof createDb>
  const id: Record<string, string> = {}
  const matter = async (name: string) => (await db.select().from(matters).where(eq(matters.id, id[name]!)))[0]!
  const rate = async (name: string) => await matterRate(db, await matter(name))

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [plain, special] = await db.insert(contacts).values([
      { type: 'company', displayName: 'Plain Co', companyName: 'Plain Co' },
      { type: 'company', displayName: 'Special Co', companyName: 'Special Co', hourlyRateCents: 35000 }
    ]).returning()
    const base = { statusId: status!.id, openedOn: '2026-10-01' }
    const rows = await db.insert(matters).values([
      { ...base, number: '1', title: 'plain', clientId: plain!.id, billingMode: 'hourly' },
      { ...base, number: '2', title: 'plainOwn', clientId: plain!.id, billingMode: 'mixed', hourlyRateCents: 42500 },
      { ...base, number: '3', title: 'special', clientId: special!.id, billingMode: 'hourly' },
      { ...base, number: '4', title: 'specialOwn', clientId: special!.id, billingMode: 'hourly', hourlyRateCents: 0 },
      { ...base, number: '5', title: 'flat', clientId: special!.id, billingMode: 'flat_fee' }
    ]).returning()
    for (const r of rows) id[r.title] = r.id
  })
  afterAll(async () => { await db?.$client.end() })

  it('has no rate to fall back on until a standard one is set, and will not clear a matter into having none', async () => {
    expect(await rate('plain')).toEqual({ cents: null, from: null })
    await expect(db.transaction(tx => clearMatterRates(tx, [id.plainOwn!, id.specialOwn!]))).rejects.toThrow(/standard rate first/)
    expect((await matter('plainOwn')).hourlyRateCents).toBe(42500)
    expect((await matter('specialOwn')).hourlyRateCents).toBe(0)
  })

  it('takes the nearest rate: matter, client, standard; none on a flat fee', async () => {
    await putSetting(db, STANDARD_RATE, { cents: 50000 })
    const expected = {
      plain: { cents: 50000, from: 'standard' },
      plainOwn: { cents: 42500, from: 'matter' },
      special: { cents: 35000, from: 'client' },
      specialOwn: { cents: 0, from: 'matter' },
      flat: { cents: null, from: null }
    }
    for (const [name, want] of Object.entries(expected)) {
      expect(await rate(name), name).toEqual(want)
      expect(await defaultRateCents(db, await matter(name)), name).toBe(want.cents)
    }
    // The list query follows the same rule.
    const listed = await db.select({ title: matters.title, cents: effectiveRateSql, from: rateSourceSql }).from(matters).innerJoin(contacts, eq(contacts.id, matters.clientId))
    expect(Object.fromEntries(listed.map(r => [r.title, { cents: r.cents, from: r.from }]))).toEqual(expected)
  })

  it('follows a change to the standard rate, except where there is an exception', async () => {
    await putSetting(db, STANDARD_RATE, { cents: 55000 })
    expect((await rate('plain')).cents).toBe(55000)
    expect((await rate('plainOwn')).cents).toBe(42500)
    expect((await rate('special')).cents).toBe(35000)
  })

  it('clears only the matters chosen, which then follow the client or the standard', async () => {
    const changed = await db.transaction(tx => clearMatterRates(tx, [id.plainOwn!, id.plain!]))
    expect(changed.map(c => [c.before.title, c.before.hourlyRateCents, c.after.hourlyRateCents])).toEqual([['plainOwn', 42500, null]])
    expect(await rate('plainOwn')).toEqual({ cents: 55000, from: 'standard' })
    expect((await rate('specialOwn')).cents).toBe(0)
    await db.transaction(tx => clearMatterRates(tx, [id.specialOwn!]))
    expect(await rate('specialOwn')).toEqual({ cents: 35000, from: 'client' })
  })
})
