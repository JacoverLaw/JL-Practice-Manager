/**
 * The dashboard: widget layouts per role, and what each widget reads, against
 * a real Postgres database (TEST_DATABASE_URL).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bankTransactions, bills, contacts, invoices, ledgerAccounts, matterStatuses, matters, timeEntries, users } from '../server/db/schema'
import { createDraft, issueInvoice } from '../server/utils/billing'
import { postEntry } from '../server/utils/ledger'
import { recordTrust } from '../server/utils/trust'
import { saveNotion, clearNotionCache, type NotionApi } from '../server/utils/notion'
import { bankWidget, billsWidget, dashboardData, hoursWidget, invoicesWidget, keyNumbers, mattersWidget, notionTasksWidget, plWidget, trustWidget, unbilledWidget } from '../server/utils/dashboard'
import { WIDGETS, addDays, defaultLayout, monthStart, normalizeLayout, weekStart, widgetsFor } from '../shared/dashboard'
import { dollarsShort, moneyScale } from '../app/utils/dashboard'

describe('dashboard layouts', () => {
  it('gives the accountant only the money widgets', () => {
    const ids = widgetsFor('accountant').map(w => w.id)
    expect(ids).toEqual(['numbers', 'aging', 'pl', 'cash', 'bank', 'bills'])
    expect(widgetsFor('owner')).toHaveLength(WIDGETS.length)
  })

  it('drops widgets a role may not see, drops repeats, and adds new widgets hidden at the end', () => {
    const layout = normalizeLayout({ widgets: [
      { id: 'pl', size: 3, shown: true },
      { id: 'timers', size: 1, shown: true },
      { id: 'pl', size: 1, shown: false }
    ] }, 'accountant')
    expect(layout.widgets[0]).toEqual({ id: 'pl', size: 3, shown: true })
    expect(layout.widgets.map(w => w.id)).toEqual(['pl', 'numbers', 'aging', 'cash', 'bank', 'bills'])
    expect(layout.widgets.slice(1).every(w => !w.shown)).toBe(true)
    expect(normalizeLayout(null, 'owner')).toEqual(defaultLayout('owner'))
    expect(defaultLayout('owner').widgets.find(w => w.id === 'matters')?.shown).toBe(false)
  })

  it('works out weeks and months', () => {
    expect(weekStart('2026-12-06')).toBe('2026-11-30') // a Sunday belongs to the week from Monday
    expect(weekStart('2026-11-30')).toBe('2026-11-30')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(monthStart('2026-12-06')).toBe('2026-12-01')
    expect(monthStart('2026-12-06', 5)).toBe('2026-07-01')
    expect(monthStart('2027-01-15', 1)).toBe('2026-12-01')
  })
})

describe('chart scales', () => {
  it('rises from zero in even, round steps to at least the largest amount', () => {
    expect(moneyScale(4102500)).toEqual({ top: 5000000, ticks: [0, 1000000, 2000000, 3000000, 4000000, 5000000] })
    for (const max of [0, 99, 12345, 625000, 999999, 5000000, 123456789]) {
      const { top, ticks } = moneyScale(max)
      expect(top).toBeGreaterThanOrEqual(max)
      expect(ticks[0]).toBe(0)
      expect(ticks.at(-1)).toBe(top)
      expect(ticks.length).toBeLessThanOrEqual(6)
    }
  })

  it('shortens axis amounts', () => {
    expect([0, 750000, 4000000, 120000000].map(dollarsShort)).toEqual(['$0', '$7.5K', '$40K', '$1.2M'])
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('dashboard widgets', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let clientId: string
  let matterId: string
  let otherMatterId: string
  const today = '2026-12-06'

  beforeAll(async () => {
    process.env.NUXT_SECRETS_KEY = randomBytes(32).toString('base64')
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const [client] = await db.insert(contacts).values({ type: 'company', displayName: 'Copper Fox Apparel', companyName: 'Copper Fox Apparel' }).returning()
    clientId = client!.id
    const [status] = await db.select().from(matterStatuses).where(eq(matterStatuses.isClosed, false)).limit(1)
    const [m] = await db.insert(matters).values({ number: '2026-0001', title: 'COPPER FOX opposition', clientId, statusId: status!.id, openedOn: '2026-09-01', billingMode: 'hourly', hourlyRateCents: 40000, notionTag: 'Copper Fox' }).returning()
    matterId = m!.id
    const [m2] = await db.insert(matters).values({ number: '2026-0002', title: 'COPPER FOX renewal', clientId, statusId: status!.id, openedOn: '2026-10-01', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    otherMatterId = m2!.id

    // An invoice for 2.5 hours, issued Oct 1 and due Oct 31: 36 days late on Dec 6.
    await db.insert(timeEntries).values({ matterId, userId, workedOn: '2026-09-20', minutes: 150, description: 'Brief', rateCents: 40000 })
    await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId }, userId)
      await issueInvoice(tx, draft.id, '2026-10-01')
      await tx.update(invoices).set({ dueOn: '2026-10-31' }).where(eq(invoices.id, draft.id))
    })
    // Unbilled work this week: Monday 1 h, Wednesday 30 min (not billable work is left out).
    await db.insert(timeEntries).values([
      { matterId, userId, workedOn: '2026-11-30', minutes: 60, description: 'Call', rateCents: 40000 },
      { matterId: otherMatterId, userId, workedOn: '2026-12-02', minutes: 30, description: 'Renewal', rateCents: 40000 },
      { matterId, userId, workedOn: '2026-12-02', minutes: 45, description: 'Admin', rateCents: 40000, billable: false }
    ])

    // Money: $5,000 in from fees in November, $1,200 rent in December.
    const [rent] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.type, 'expense')).limit(1)
    await db.transaction(tx => postEntry(tx, { date: '2026-11-10', memo: 'Fees', source: 'manual', userId, lines: [
      { account: 'operating_bank', debitCents: 500000 }, { account: 'fee_income', creditCents: 500000 }
    ] }))
    await db.transaction(tx => postEntry(tx, { date: '2026-12-02', memo: 'Rent', source: 'manual', userId, lines: [
      { account: { id: rent!.id }, debitCents: 120000 }, { account: 'operating_bank', creditCents: 120000 }
    ] }))
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('shows the key numbers each role may see', async () => {
    const owner = await keyNumbers(db, 'owner', today)
    expect(owner.cash).toEqual({ cents: 380000, fromBank: false, monthChangeCents: -120000 })
    expect(owner.unbilled).toEqual({ cents: 40000 + 20000, minutes: 90, matters: 2 })
    expect(owner.owed).toEqual({ cents: 100000, overdueCents: 100000 })
    expect(owner.net).toEqual({ cents: -120000, lastMonthCents: 500000, month: '2026-12-01' })
    const accountant = await keyNumbers(db, 'accountant', today)
    expect(accountant.unbilled).toBeUndefined()
    expect(accountant.cash?.cents).toBe(380000)
  })

  it('lists matters ready to bill and invoices that are late', async () => {
    const unbilled = await unbilledWidget(db)
    expect(unbilled.matters.map(m => [m.title, m.cents])).toEqual([['COPPER FOX opposition', 40000], ['COPPER FOX renewal', 20000]])
    expect(unbilled.oldest).toBe('2026-11-30')
    const inv = await invoicesWidget(db, today)
    expect(inv.overdueCount).toBe(1)
    expect(inv.rows[0]).toMatchObject({ client: 'Copper Fox Apparel', daysLate: 36, owedCents: 100000 })
  })

  it('totals money in and out for six months', async () => {
    const pl = await plWidget(db, today)
    expect(pl.months.map(m => m.month)).toEqual(['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01'])
    expect(pl.months[4]).toMatchObject({ incomeCents: 500000, expenseCents: 0 })
    expect(pl.months[5]).toMatchObject({ incomeCents: 0, expenseCents: 120000, netCents: -120000 })
    expect(pl.costs).toHaveLength(1)
    expect(pl.costs[0]!.cents).toBe(120000)
  })

  it('adds up billable hours by day this week', async () => {
    const h = await hoursWidget(db, today)
    expect(h.from).toBe('2026-11-30')
    expect(h.days.map(d => d.minutes)).toEqual([60, 0, 30, 0, 0, 0, 0])
    expect(h.cents).toBe(60000)
  })

  it('counts bank lines waiting and bills to pay', async () => {
    const [op] = await db.select().from(bankAccounts).where(eq(bankAccounts.kind, 'checking'))
    await db.insert(bankTransactions).values([
      { bankAccountId: op!.id, postedOn: '2026-12-01', description: 'ACME', amountCents: -500, fingerprint: 'a' },
      { bankAccountId: op!.id, postedOn: '2026-11-28', description: 'Deposit', amountCents: 9000, fingerprint: 'b' }
    ])
    const bank = await bankWidget(db)
    expect(bank).toMatchObject({ waiting: 2, oldest: '2026-11-28', suggested: 0 })
    const [vendor] = await db.insert(contacts).values({ type: 'company', displayName: 'Search Co', companyName: 'Search Co', isVendor: true }).returning()
    await db.insert(bills).values({ vendorId: vendor!.id, billedOn: '2026-11-20', dueOn: '2026-12-01', totalCents: 145000 })
    const b = await billsWidget(db, today)
    expect(b).toMatchObject({ totalCents: 145000, count: 1 })
    expect(b.rows[0]).toMatchObject({ vendor: 'Search Co', late: true })
  })

  it('sums trust held by client', async () => {
    await db.transaction(tx => recordTrust(tx, { matterId, kind: 'deposit', date: '2026-12-01', amountCents: 250000, party: 'Copper Fox', method: 'check', memo: 'Retainer' }, userId))
    const t = await trustWidget(db)
    expect(t).toMatchObject({ totalCents: 250000, clientCount: 1, lastReconciled: null })
    expect(t.clients[0]).toMatchObject({ clientName: 'Copper Fox Apparel', cents: 250000 })
  })

  it('lists open matters with the latest activity first', async () => {
    const m = await mattersWidget(db)
    expect(m.rows.map(r => r.title)).toContain('COPPER FOX renewal')
    expect(m.rows).toHaveLength(2)
  })

  it('loads only the widgets asked for', async () => {
    const out = await dashboardData(db, 'owner', ['bank', 'hours'], today)
    expect(Object.keys(out).sort()).toEqual(['bank', 'hours'])
  })

  it('shows Notion tasks due within a week, with their matter', async () => {
    expect(await notionTasksWidget(db, today)).toMatchObject({ connected: false, rows: [] })
    await saveNotion(db, { clientHubId: 'hub', clientHubName: 'Client Hub', tasksId: 'tasks', tasksName: 'Tasks' }, 'ntn_good_secret_0123456789', 'Example Law')
    clearNotionCache()
    const task = (id: string, name: string, due: string | null, tags: string[]) => ({
      object: 'page', id, url: `https://notion.so/${id}`,
      properties: { Name: { type: 'title', title: [{ plain_text: name }] }, Due: { type: 'date', date: due ? { start: due } : null }, Tags: { type: 'multi_select', multi_select: tags.map(name => ({ name })) } }
    })
    const api: NotionApi = async () => ({ results: [
      task('t1', 'Send brief', '2026-12-05', ['Copper Fox']),
      task('t2', 'File renewal', '2026-12-10', []),
      task('t3', 'Later', '2026-12-30', []),
      task('t4', 'Someday', null, [])
    ], has_more: false }) as any
    const w = await notionTasksWidget(db, today, { api })
    expect(w.rows.map(r => [r.name, r.overdue])).toEqual([['Send brief', true], ['File renewal', false]])
    expect(w.rows[0]!.matter).toEqual({ id: matterId, title: 'COPPER FOX opposition' })
  })
})
