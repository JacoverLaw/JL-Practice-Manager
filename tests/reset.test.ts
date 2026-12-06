/** "Start fresh" against a real Postgres database (TEST_DATABASE_URL). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { getTableName } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import * as schema from '../server/db/schema'
import { applyImport, planImport, type ClioData } from '../server/utils/clioImport'
import { recordTrust } from '../server/utils/trust'
import { lockedThrough } from '../server/utils/ledger'
import { putSetting } from '../server/utils/settings'
import { KEPT, WIPED, resetPreview, startFresh } from '../server/utils/reset'

const { appSettings, auditLog, bankAccounts, bankRules, bankTransactions, captureRules, contacts, invoices, journalEntries, ledgerAccounts, matters, payments, plaidAccounts, plaidItems, plaidTransactions, resetCarryover, timeEntries, trustTransactions, users } = schema

describe('the reset lists', () => {
  it('account for every table, so a new one cannot be forgotten', () => {
    const all = Object.values(schema).filter((x): x is PgTable => x instanceof PgTable).map(getTableName).sort()
    const listed = [...WIPED.map(([, t]) => t), ...KEPT].map(getTableName).sort()
    expect(listed).toEqual(all)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('starting fresh', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  const clio: ClioData = {
    notes: [],
    contacts: [
      { id: 101, type: 'Company', name: 'Halcyon Robotics, Inc.', updated_at: '2026-01-05T10:00:00Z' },
      { id: 102, type: 'Company', name: 'Corsearch', updated_at: '2026-01-05T10:00:00Z' }
    ],
    matters: [
      { id: 501, description: 'Opposition', status: 'Closed', open_date: '2024-06-01', client: { id: 101 }, updated_at: '2026-01-05T10:00:00Z' },
      { id: 502, description: 'HALCYON word mark', status: 'open', open_date: '2025-03-01', client: { id: 101 }, updated_at: '2026-01-05T10:00:00Z' }
    ],
    relationships: [],
    activities: [
      { id: 9001, type: 'TimeEntry', date: '2026-10-02', quantity_in_hours: 1, price: 400, total: 400, note: 'Review office action', billed: true, matter: { id: 502 }, bill: { id: 7001 } }
    ],
    bills: [
      { id: 7001, number: '1203', state: 'paid', issued_at: '2026-10-31', due_at: '2026-11-30', paid_at: '2026-11-10', total: 400, paid: 400, balance: 0, matters: [{ id: 502 }] }
    ]
  }
  const run = () => db.transaction(async tx => applyImport(tx, await planImport(tx, clio), userId))

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    await run()

    // Testing leaves its marks: a matter made here in between, Notion pages, outside ids, trust money, bank lines, rules.
    const [halcyon] = await db.select().from(contacts).where(eq(contacts.clioId, 101))
    const [corsearch] = await db.select().from(contacts).where(eq(contacts.clioId, 102))
    const [mark] = await db.select().from(matters).where(eq(matters.clioId, 502))
    const [status] = await db.select().from(schema.matterStatuses).limit(1)
    await db.insert(matters).values({ number: '3', title: 'Made here', clientId: halcyon!.id, statusId: status!.id, openedOn: '2026-12-01', billingMode: 'hourly', notionPageId: 'page-local' })
    await db.insert(schema.matterCounters).values({ year: 0, last: 3 }).onConflictDoUpdate({ target: schema.matterCounters.year, set: { last: 3 } })
    await db.update(matters).set({ notionName: 'Halcyon mark', notionPageId: 'page-502', notionTag: 'HALCYON', driveFolderId: 'drive-502' }).where(eq(matters.id, mark!.id))
    await db.update(contacts).set({ confidoClientId: 'cf_1', driveFolderId: 'drive-halcyon' }).where(eq(contacts.id, halcyon!.id))
    await db.update(contacts).set({ isVendor: true, vendor1099: true, billVendorId: 'bill_9' }).where(eq(contacts.id, corsearch!.id))
    await db.transaction(tx => recordTrust(tx, { matterId: mark!.id, kind: 'deposit', date: '2026-11-02', amountCents: 50000, party: 'Halcyon', method: 'check', memo: 'Advance' }, userId))
    const [expense] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.type, 'expense')).limit(1)
    const [bank] = await db.select().from(bankAccounts).limit(1)
    await db.insert(bankRules).values({ contains: 'CORSEARCH', accountId: expense!.id, payeeId: corsearch!.id })
    await db.insert(captureRules).values({ email: 'gc@halcyon.example', matterId: mark!.id })
    await db.insert(bankTransactions).values([
      { bankAccountId: bank!.id, postedOn: '2026-12-01', description: 'CORSEARCH', amountCents: -12500, fingerprint: 'f1' }
    ] as any)
    const [item] = await db.insert(plaidItems).values({ itemId: 'item-1', accessTokenEnc: 'x', institutionName: 'Chase' }).returning()
    await db.insert(plaidAccounts).values({ id: 'acct-1', itemId: item!.id, name: 'Operating', bankAccountId: bank!.id, startsOn: '2026-11-01' })
    await db.insert(plaidTransactions).values([
      { id: 't-dec', plaidAccountId: 'acct-1', date: '2026-12-01', description: 'CORSEARCH', amountCents: -12500, pending: false },
      { id: 't-jan', plaidAccountId: 'acct-1', date: '2027-01-04', description: 'CORSEARCH', amountCents: -9900, pending: false }
    ])
    await putSetting(db, 'books', { lockedThrough: '2026-10-31' })
    await putSetting(db, 'invoice', { firmName: 'Jacover Law' })
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('says what would go and what cannot come back, without deleting', async () => {
    const p = await resetPreview(db)
    const of = (label: string) => p.deletes.find(d => d.label === label)!.count
    expect([of('Contacts'), of('Matters'), of('Time entries'), of('Invoices'), of('Payments'), of('Trust entries'), of('Bank lines')]).toEqual([2, 3, 1, 1, 1, 1, 1])
    expect(p.notInClio).toMatchObject({ contacts: 0, matters: 1, mattersWithNotion: 1 })
    expect(p.carried).toEqual({ matters: 2, notionPages: 1 })
    expect(await db.$count(matters)).toBe(3)
  })

  it('clears the records and keeps the setup', async () => {
    const before = { users: await db.$count(users), accounts: await db.$count(ledgerAccounts), audit: await db.$count(auditLog), rules: await db.$count(bankRules) }
    const result = await db.transaction(tx => startFresh(tx, { bankFeedStartsOn: '2027-01-01' }))
    expect(result.deleted).toMatchObject({ 'Contacts': 2, 'Matters': 3, 'Trust entries': 1, 'Invoices': 1 })
    for (const [label, table] of WIPED) expect([label, await db.$count(table)]).toEqual([label, 0])
    expect({ users: await db.$count(users), accounts: await db.$count(ledgerAccounts), audit: await db.$count(auditLog), rules: await db.$count(bankRules) }).toEqual(before)
    expect(await db.$count(plaidTransactions)).toBe(2)
    expect((await db.select().from(appSettings).where(eq(appSettings.key, 'invoice')))[0]!.value).toEqual({ firmName: 'Jacover Law' })
    expect(await lockedThrough(db)).toBeNull()
    expect((await db.select().from(bankRules))[0]!.payeeId).toBeNull()
    expect((await db.select().from(plaidAccounts))[0]!.startsOn).toBe('2027-01-01')
  })

  it('leaves the books guarded afterwards', async () => {
    await run()
    const [mark] = await db.select().from(matters).where(eq(matters.clioId, 502))
    await db.transaction(tx => recordTrust(tx, { matterId: mark!.id, kind: 'deposit', date: '2026-11-20', amountCents: 1000, party: 'Halcyon', method: 'check', memo: 'Advance' }, userId))
    await expect(db.delete(trustTransactions)).rejects.toThrow()
    await expect(db.delete(journalEntries)).rejects.toThrow()
  })

  it('gives matters back their numbers and Notion pages on the next copy from Clio', async () => {
    const ms = await db.select().from(matters).orderBy(matters.number)
    expect(ms.map(m => [m.number, m.clioId, m.notionPageId, m.notionTag, m.driveFolderId])).toEqual([['1', 501, null, null, null], ['2', 502, 'page-502', 'HALCYON', 'drive-502']])
    const [halcyon] = await db.select().from(contacts).where(eq(contacts.clioId, 101))
    const [corsearch] = await db.select().from(contacts).where(eq(contacts.clioId, 102))
    expect(halcyon!.confidoClientId).toBe('cf_1')
    expect(halcyon!.driveFolderId).toBe('drive-halcyon')
    expect(corsearch).toMatchObject({ isVendor: true, vendor1099: true, billVendorId: 'bill_9' })
    expect((await db.select().from(bankRules))[0]!.payeeId).toBe(corsearch!.id)
    expect((await db.select().from(captureRules))[0]).toMatchObject({ email: 'gc@halcyon.example', matterId: ms[1]!.id })
    expect(await db.$count(resetCarryover)).toBe(0)
    expect([await db.$count(timeEntries), await db.$count(invoices), await db.$count(payments)]).toEqual([1, 1, 1])
  })

  it('numbers a matter new in Clio after the highest number ever used', async () => {
    clio.matters!.push({ id: 503, description: 'New in December', status: 'open', open_date: '2026-12-20', client: { id: 101 }, updated_at: '2026-12-20T10:00:00Z' })
    await run()
    const [m] = await db.select().from(matters).where(eq(matters.clioId, 503))
    expect(m!.number).toBe('4')
  })
})
