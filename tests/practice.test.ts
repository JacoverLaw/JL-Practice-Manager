/**
 * Matter numbering and conflict search run against a real Postgres database
 * (TEST_DATABASE_URL): numbering relies on row locks and the conflict search on
 * the pg_trgm extension, so neither can be faked.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, matterContacts, matterStatuses, matters } from '../server/db/schema'
import { countMatches, nextMatterNumber, reserveMatterNumbers, searchConflicts, templateValues } from '../server/utils/practice'
import { ContactInput, MatterCreateInput, MatterTemplateInput, MatterUpdateInput, contactDisplayName, parseDollars } from '../shared/practice'

describe('contact and matter input', () => {
  it('builds display names', () => {
    expect(contactDisplayName({ type: 'person', firstName: 'Dana', lastName: 'Okafor' })).toBe('Dana Okafor')
    expect(contactDisplayName({ type: 'person', firstName: null, lastName: 'Okafor' })).toBe('Okafor')
    expect(contactDisplayName({ type: 'company', companyName: ' Halcyon Robotics, Inc. ' })).toBe('Halcyon Robotics, Inc.')
  })

  it('requires a name', () => {
    expect(ContactInput.safeParse({ type: 'person', firstName: '', lastName: '' }).success).toBe(false)
    expect(ContactInput.safeParse({ type: 'company', companyName: '' }).success).toBe(false)
    expect(ContactInput.safeParse({ type: 'company', companyName: 'Acme', email: '' }).success).toBe(true)
  })

  it('reads dollar amounts as whole cents', () => {
    expect(parseDollars('$1,850.50')).toBe(185050)
    expect(parseDollars('425')).toBe(42500)
    expect(parseDollars('19.99')).toBe(1999)
    expect(parseDollars('')).toBeNull()
    expect(parseDollars('abc')).toBeNull()
    expect(parseDollars('-5')).toBeNull()
  })

  it('leaves tags and parties alone when an edit does not mention them', () => {
    const parsed = MatterUpdateInput.parse({ title: 'Renamed' })
    expect(parsed.tagIds).toBeUndefined()
    expect(parsed.parties).toBeUndefined()
    expect(Object.keys(MatterUpdateInput.parse({ statusId: '7b0e3a52-5a5b-4c0e-9f43-0d1c5a1b2c3e' }))).toEqual(['statusId'])
  })

  it('keeps only the fee that fits a package\'s billing mode', () => {
    const input = MatterTemplateInput.parse({ name: ' One class ', billingMode: 'flat_fee', flatFeeCents: 185000, hourlyRateCents: 42500 })
    expect(input.name).toBe('One class')
    expect(templateValues(input)).toMatchObject({ flatFeeCents: 185000, hourlyRateCents: null })
    expect(templateValues({ ...input, billingMode: 'hourly' })).toMatchObject({ flatFeeCents: null, hourlyRateCents: 42500 })
    expect(templateValues({ ...input, billingMode: 'mixed' })).toMatchObject({ flatFeeCents: 185000, hourlyRateCents: 42500 })
    expect(MatterTemplateInput.safeParse({ name: '', billingMode: 'flat_fee' }).success).toBe(false)
  })

  it('will not open a matter without a conflict search', () => {
    const base = {
      title: 'Test',
      clientId: '7b0e3a52-5a5b-4c0e-9f43-0d1c5a1b2c3d',
      statusId: '7b0e3a52-5a5b-4c0e-9f43-0d1c5a1b2c3e',
      billingMode: 'hourly',
      openedOn: '2026-12-01'
    }
    expect(MatterCreateInput.safeParse(base).success).toBe(false)
    expect(MatterCreateInput.safeParse({ ...base, conflict: { terms: [] } }).success).toBe(false)
    expect(MatterCreateInput.safeParse({ ...base, conflict: { terms: ['Acme'] } }).success).toBe(true)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('matter numbers and conflict search', () => {
  let db: ReturnType<typeof createDb>
  const ids: Record<string, string> = {}

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)

    const people = [
      ['halcyon', 'company', 'Halcyon Robotics, Inc.'],
      ['dana', 'person', 'Dana Okafor'],
      ['brightline', 'company', 'Brightline Beverage Co.'],
      ['unrelated', 'company', 'Northwind Traders']
    ] as const
    for (const [key, type, displayName] of people) {
      const [row] = await db.insert(contacts).values({ type, displayName, companyName: type === 'company' ? displayName : null }).returning()
      ids[key] = row!.id
    }
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [matter] = await db.insert(matters).values({
      number: '2025-0001', title: 'HALCYON word mark', clientId: ids.halcyon!, statusId: status!.id, billingMode: 'hourly', openedOn: '2025-03-01'
    }).returning()
    await db.insert(matterContacts).values({ matterId: matter!.id, contactId: ids.brightline!, role: 'Opposing party' })
  })

  afterAll(async () => {
    await db.$client.end()
  })

  it('numbers matters 1, 2, 3 and can set several aside at once', async () => {
    const got = await db.transaction(async tx => [await nextMatterNumber(tx), await nextMatterNumber(tx), ...await reserveMatterNumbers(tx, 3)])
    expect(got).toEqual(['1', '2', '3', '4', '5'])
    expect(await db.transaction(tx => reserveMatterNumbers(tx, 0))).toEqual([])
  })

  it('does not use up a number when the matter is rolled back', async () => {
    await expect(db.transaction(async (tx) => {
      await nextMatterNumber(tx)
      throw new Error('abandon')
    })).rejects.toThrow('abandon')
    expect(await db.transaction(tx => nextMatterNumber(tx))).toBe('6')
  })

  it('never hands two simultaneous matters the same number', async () => {
    const got = await Promise.all(Array.from({ length: 8 }, () => db.transaction(tx => nextMatterNumber(tx))))
    expect(new Set(got).size).toBe(8)
    expect(Math.max(...got.map(Number))).toBe(14)
  })

  it('finds a near-miss spelling and shows how the contact is involved', async () => {
    const [res] = await searchConflicts(db, ['Halcyon Robotic'])
    const hit = res!.matches.find(m => m.id === ids.halcyon)
    expect(hit).toBeTruthy()
    expect(hit!.involvements).toEqual([expect.objectContaining({ number: '2025-0001', role: 'Client' })])
  })

  it('finds an opposing party by part of the name', async () => {
    const [res] = await searchConflicts(db, ['brightline'])
    const hit = res!.matches.find(m => m.id === ids.brightline)
    expect(hit!.involvements[0]!.role).toBe('Opposing party')
  })

  it('finds matter titles', async () => {
    const [res] = await searchConflicts(db, ['Halcyon'])
    expect(res!.matches.some(m => m.kind === 'matter' && m.name.includes('HALCYON word mark'))).toBe(true)
  })

  it('leaves out a party being added who is on no other matter, and reports nothing for an unknown name', async () => {
    const results = await searchConflicts(db, ['Dana Okafor', 'Zephyrine Quux'], [ids.dana!])
    expect(countMatches(results)).toBe(0)
    expect(results.map(r => r.term)).toEqual(['Dana Okafor', 'Zephyrine Quux'])
  })

  it('still shows a party being added when they are already on another matter', async () => {
    const [res] = await searchConflicts(db, ['Brightline Beverage Co.'], [ids.brightline!])
    const hit = res!.matches.find(m => m.id === ids.brightline)
    expect(hit!.involvements).toEqual([expect.objectContaining({ number: '2025-0001', role: 'Opposing party' })])
  })

  it('treats % and _ as plain characters', async () => {
    const results = await searchConflicts(db, ['%', '_'])
    expect(countMatches(results)).toBe(0)
  })
})
