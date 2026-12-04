/** Switching off Clio, against a real Postgres database (TEST_DATABASE_URL). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { clioImports, invoices, ledgerAccounts, users } from '../server/db/schema'
import { applyImport, planImport, type ClioData } from '../server/utils/clioImport'
import { postEntry } from '../server/utils/ledger'
import { putSetting } from '../server/utils/settings'
import { peekNextInvoiceNumber } from '../server/utils/billing'
import { continueInvoiceNumbers, cutoverStatus, mustAllowClioImport, setClioImportOff } from '../server/utils/cutover'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('switching off Clio', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  const T = '2026-01-05T10:00:00Z'
  const bill = (id: number, number: string) => ({ id, number, state: 'paid', issued_at: '2026-03-31', total: 100, paid: 100, balance: 0, client: { id: 101 }, matters: [{ id: 501 }], updated_at: T })
  const clio: ClioData = {
    notes: [],
    contacts: [{ id: 101, type: 'Company', name: 'Halcyon Robotics, Inc.', updated_at: T }],
    matters: [{ id: 501, description: 'HALCYON word mark', status: 'open', open_date: '2025-01-01', client: { id: 101 }, updated_at: T }],
    relationships: [],
    activities: [],
    bills: [bill(801, '1183'), bill(802, '1184'), bill(803, 'R-7')]
  }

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

  it('starts with nothing done', async () => {
    const s = await cutoverStatus(db)
    expect(s).toMatchObject({
      lastImport: { at: null, done: false },
      invoiceNumber: { highestClio: null, next: 1001, done: true },
      trust: { cents: 0, matters: 0 },
      opening: { date: null, done: false, entriesBefore: 0 },
      lock: { through: null, done: false },
      importOff: false
    })
  })

  it('continues invoice numbers after the highest that came from Clio', async () => {
    await db.transaction(async tx => applyImport(tx, await planImport(tx, clio), userId))
    expect(await db.$count(invoices)).toBe(3)
    expect((await cutoverStatus(db)).invoiceNumber).toEqual({ highestClio: 1184, next: 1001, done: false })
    expect(await db.transaction(tx => continueInvoiceNumbers(tx))).toBe(1185)
    expect((await cutoverStatus(db)).invoiceNumber).toEqual({ highestClio: 1184, next: 1185, done: true })
    // Pressing it again changes nothing, and it never moves numbering backwards.
    await db.execute(sql`update invoice_counters set last = 2000`)
    expect(await db.transaction(tx => continueInvoiceNumbers(tx))).toBe(2001)
    expect(await peekNextInvoiceNumber(db)).toBe(2001)
  })

  it('counts the last copy only when it was made on or after the first day here', async () => {
    await db.insert(clioImports).values({ userId, summary: {}, at: new Date('2026-12-30T18:00:00Z') })
    expect((await cutoverStatus(db)).lastImport.done).toBe(false)
    // 3 AM UTC on January 1 is still December 31 in Chicago.
    await db.insert(clioImports).values({ userId, summary: {}, at: new Date('2027-01-01T03:00:00Z') })
    expect((await cutoverStatus(db)).lastImport.done).toBe(false)
    await db.insert(clioImports).values({ userId, summary: {}, at: new Date('2027-01-01T15:00:00Z') })
    expect((await cutoverStatus(db)).lastImport.done).toBe(true)
  })

  it('sees opening balances, entries dated too early, and the closed period', async () => {
    const acct: Record<string, string> = {}
    for (const a of await db.select().from(ledgerAccounts)) acct[a.systemKey ?? a.code] = a.id
    const post = (date: string, a: string, b: string) => db.transaction(tx => postEntry(tx, {
      date, memo: 'Test', source: 'manual', userId,
      lines: [{ account: { id: acct[a]! }, debitCents: 5000 }, { account: { id: acct[b]! }, creditCents: 5000 }]
    }))
    await post('2026-12-15', 'operating_bank', 'fee_income')
    expect((await cutoverStatus(db)).opening).toEqual({ date: null, done: false, entriesBefore: 1 })
    await post('2027-01-01', 'operating_bank', 'opening_balances')
    expect((await cutoverStatus(db)).opening).toEqual({ date: '2027-01-01', done: true, entriesBefore: 1 })

    await putSetting(db, 'books', { lockedThrough: '2026-11-30' })
    expect((await cutoverStatus(db)).lock).toEqual({ through: '2026-11-30', done: false })
    await putSetting(db, 'books', { lockedThrough: '2026-12-31' })
    expect((await cutoverStatus(db)).lock).toEqual({ through: '2026-12-31', done: true })
  })

  it('refuses a copy from Clio once it is switched off, and allows it again when switched on', async () => {
    await expect(mustAllowClioImport(db)).resolves.toBeUndefined()
    await db.transaction(tx => setClioImportOff(tx, true))
    expect((await cutoverStatus(db)).importOff).toBe(true)
    await expect(mustAllowClioImport(db)).rejects.toThrow(/switched off/)
    await db.transaction(tx => setClioImportOff(tx, false))
    await expect(mustAllowClioImport(db)).resolves.toBeUndefined()
    expect(await db.$count(invoices, eq(invoices.status, 'paid'))).toBe(3)
  })
})
