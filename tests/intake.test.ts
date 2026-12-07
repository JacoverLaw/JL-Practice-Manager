/**
 * Intake: prospective clients. The pure rules run everywhere; the conflict
 * search and client status run against a real Postgres (TEST_DATABASE_URL).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, intakes, matterStatuses, matters } from '../server/db/schema'
import { searchConflicts } from '../server/utils/practice'
import { checkCoversTerms, clientStatusSql } from '../server/utils/intake'
import { IntakeCreateInput, IntakeUpdateInput, intakeConflictTerms, intakeSteps, nextStep, splitMarks, touchesConflict } from '../shared/intake'

describe('intake rules', () => {
  it('splits marks typed in one box', () => {
    expect(splitMarks('EMBER & OAK (word), EMBER (logo)\nOAKLINE; x')).toEqual(['EMBER & OAK', 'EMBER', 'OAKLINE'])
    expect(splitMarks(null)).toEqual([])
  })

  it('searches every name on the intake once', () => {
    const terms = intakeConflictTerms({
      contactName: 'Northwind Coffee Roasters LLC',
      personName: 'Dana Ruiz',
      otherParties: [{ name: 'Ember Roast Co.' }, { name: 'dana ruiz' }],
      marks: 'EMBER & OAK'
    }, ['Northwind Coffee'])
    expect(terms).toEqual(['Northwind Coffee Roasters LLC', 'Dana Ruiz', 'Ember Roast Co.', 'EMBER & OAK', 'Northwind Coffee'])
  })

  it('knows which edits make the conflict check stale', () => {
    expect(touchesConflict(IntakeUpdateInput.parse({ consultNotes: 'x' }))).toBe(false)
    expect(touchesConflict(IntakeUpdateInput.parse({ marks: 'NEW MARK' }))).toBe(true)
    expect(touchesConflict(IntakeUpdateInput.parse({ otherParties: [] }))).toBe(true)
  })

  it('needs a name for a new prospect, or an existing contact', () => {
    expect(IntakeCreateInput.safeParse({ type: 'person', title: 'Trademark' }).success).toBe(false)
    expect(IntakeCreateInput.safeParse({ type: 'company', companyName: 'Acme', title: 'Trademark' }).success).toBe(true)
    expect(IntakeCreateInput.safeParse({ contactId: '7b0e3a52-5a5b-4c0e-9f43-0d1c5a1b2c3d', title: 'New mark' }).success).toBe(true)
    expect(IntakeCreateInput.safeParse({ type: 'company', companyName: 'Acme', title: '' }).success).toBe(false)
  })

  it('walks the steps and names the next one', () => {
    const base = { stage: 'inquiry' as const, consultAt: null, conflictClearedAt: null, hasConflictCheck: false, letterSentAt: null, letterSignedAt: null }
    expect(nextStep(base)).toBe('Run conflict check')
    expect(nextStep({ ...base, hasConflictCheck: true })).toBe('Review conflict check')
    expect(nextStep({ ...base, hasConflictCheck: true, conflictClearedAt: 'x' })).toBe('Book consult')
    const signed = { ...base, stage: 'ready' as const, hasConflictCheck: true, conflictClearedAt: 'x', consultAt: 'x', letterSentAt: 'x', letterSignedAt: 'x' }
    expect(nextStep(signed)).toBe('Open as client')
    expect(intakeSteps(signed).map(s => s.state)).toEqual(['done', 'done', 'done', 'done', 'now'])
    expect(intakeSteps({ ...signed, stage: 'converted' }).every(s => s.state === 'done')).toBe(true)
    expect(nextStep({ ...base, stage: 'not_hired' })).toBe('Not hired')
    expect(intakeSteps({ ...base, hasConflictCheck: true, conflictClearedAt: 'x' }).map(s => `${s.name}:${s.state}`))
      .toEqual(['Intake:done', 'Conflict check:done', 'Consult:now', 'Engagement letter:todo', 'Client:todo'])
  })

  it('treats a check as current only when it searched every name now on the intake', () => {
    expect(checkCoversTerms(null, ['A'])).toBe(false)
    expect(checkCoversTerms({ terms: ['A', 'b'] }, ['a', 'B'])).toBe(true)
    expect(checkCoversTerms({ terms: ['A'] }, ['A', 'C'])).toBe(false)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('prospects in conflict checks and client status', () => {
  let db: ReturnType<typeof createDb>
  const ids: Record<string, string> = {}

  const statusOf = async (id: string) => {
    const [r] = await db.execute<{ status: string | null }>(sql`select ${clientStatusSql(sql`${id}::uuid`)} as status`)
    return r!.status
  }

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)

    for (const [key, type, name] of [
      ['northwind', 'company', 'Northwind Coffee Roasters LLC'],
      ['dana', 'person', 'Dana Ruiz'],
      ['lakeview', 'company', 'Lakeview Brewing Co.'],
      ['halden', 'company', 'Halden Audio'],
      ['former', 'company', 'Copper Fox Apparel'],
      ['nobody', 'person', 'Pat Nobody']
    ] as const) {
      const [row] = await db.insert(contacts).values({ type, displayName: name, companyName: type === 'company' ? name : null }).returning()
      ids[key] = row!.id
    }
    const statuses = await db.select().from(matterStatuses)
    const open = statuses.find(s => !s.isClosed)!
    const closed = statuses.find(s => s.isClosed)!
    await db.insert(matters).values([
      { number: '1', title: 'HALDEN portfolio', clientId: ids.halden!, statusId: open.id, billingMode: 'hourly', openedOn: '2026-01-01' },
      { number: '2', title: 'COPPER FOX opposition', clientId: ids.former!, statusId: closed.id, billingMode: 'hourly', openedOn: '2025-01-01' }
    ])

    const [nw] = await db.insert(intakes).values({
      contactId: ids.northwind!, personId: ids.dana!, title: 'EMBER & OAK application', stage: 'consult',
      otherParties: [{ name: 'Ember Roast Co.', role: 'Owner of a conflicting mark' }]
    }).returning()
    ids.nwIntake = nw!.id
    const [lv] = await db.insert(intakes).values({ contactId: ids.lakeview!, title: 'Cease and desist', stage: 'not_hired', otherParties: [] }).returning()
    ids.lvIntake = lv!.id
  })

  afterAll(async () => {
    await db.$client.end()
  })

  it('works out client status from matters and intakes', async () => {
    expect(await statusOf(ids.halden!)).toBe('client')
    expect(await statusOf(ids.former!)).toBe('former')
    expect(await statusOf(ids.northwind!)).toBe('prospect')
    expect(await statusOf(ids.lakeview!)).toBe('not_hired')
    expect(await statusOf(ids.nobody!)).toBeNull()
  })

  it('shows a prospect who never hired the firm, and the person at a prospective client', async () => {
    const [lake] = await searchConflicts(db, ['Lakeview Brewing'])
    const hit = lake!.matches.find(m => m.id === ids.lakeview)
    expect(hit!.intakes).toEqual([expect.objectContaining({ role: 'Prospective client', stage: 'not_hired', title: 'Cease and desist' })])

    const [dana] = await searchConflicts(db, ['Dana Ruiz'])
    expect(dana!.matches.find(m => m.id === ids.dana)!.intakes![0]!.role).toBe('Contact for prospective client')
  })

  it('finds a name typed on an intake that is not a contact', async () => {
    const [res] = await searchConflicts(db, ['Ember Roast'])
    const hit = res!.matches.find(m => m.kind === 'intake')
    expect(hit).toMatchObject({ id: ids.nwIntake, name: 'Ember Roast Co.' })
    expect(hit!.intakes![0]).toMatchObject({ role: 'Owner of a conflicting mark', clientName: 'Northwind Coffee Roasters LLC' })
  })

  it('does not report a prospect against their own intake', async () => {
    const results = await searchConflicts(db, ['Northwind Coffee Roasters LLC', 'Dana Ruiz', 'Ember Roast Co.'], [ids.northwind!, ids.dana!], { selfIntakeId: ids.nwIntake })
    expect(results.every(r => r.matches.length === 0)).toBe(true)
  })

  it('stops counting a prospect once they are a client with a matter', async () => {
    await db.update(intakes).set({ stage: 'converted' }).where(sql`id = ${ids.nwIntake}`)
    const [res] = await searchConflicts(db, ['Dana Ruiz'])
    expect(res!.matches.find(m => m.id === ids.dana)!.intakes).toEqual([])
    // Names typed on it still count: the intake is kept.
    const [party] = await searchConflicts(db, ['Ember Roast'])
    expect(party!.matches.some(m => m.kind === 'intake')).toBe(true)
  })
})
