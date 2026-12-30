/**
 * The Clio import is planned and applied against a real Postgres database
 * (TEST_DATABASE_URL), with made-up Clio data standing in for the API.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bills, contacts, expenses, invoiceLines, invoices, matterContacts, matters, payments, timeEntries, users } from '../server/db/schema'
import { createDraft, issueInvoice } from '../server/utils/billing'
import { applyImport, contactValues, planImport, readClio, type ClioData } from '../server/utils/clioImport'
import { billForExpense } from '../server/utils/bills'
import { nextMatterNumber } from '../server/utils/practice'

describe('reading a Clio contact', () => {
  it('maps people and companies', () => {
    expect(contactValues({ id: 1, type: 'Person', first_name: 'Dana', last_name: 'Okafor', title: 'GC', primary_email_address: ' dana@example.com ' }))
      .toMatchObject({ type: 'person', displayName: 'Dana Okafor', jobTitle: 'GC', email: 'dana@example.com', companyName: null })
    expect(contactValues({ id: 2, type: 'Company', name: 'Halcyon Robotics, Inc.', title: 'ignored' }))
      .toMatchObject({ type: 'company', displayName: 'Halcyon Robotics, Inc.', firstName: null, jobTitle: null })
  })
  it('splits a combined name and formats the primary address', () => {
    const v = contactValues({
      id: 3, type: 'Person', name: 'Mary Ann Lee',
      addresses: [{ street: '1 Side St' }, { street: '200 W Main St', city: 'Chicago', province: 'IL', postal_code: '60601', country: 'United States', primary: true }]
    })
    expect(v).toMatchObject({ firstName: 'Mary Ann', lastName: 'Lee', address: '200 W Main St\nChicago, IL 60601\nUnited States' })
  })
  it('drops control characters Postgres cannot store', () => {
    expect(contactValues({ id: 5, type: 'Company', name: 'Acme\u0000 Co\u0007' })!.displayName).toBe('Acme Co')
  })
  it('rejects a contact with no name', () => {
    expect(contactValues({ id: 4, type: 'Person', name: ' ' })).toBeNull()
  })
})

describe('reading lists from Clio', () => {
  it('follows pages and falls back when Clio rejects a field', async () => {
    const calls: string[] = []
    const get = async (path: string, query: Record<string, string | number> = {}) => {
      calls.push(path)
      const fields = String(query.fields ?? '')
      if (fields.includes('addresses')) throw Object.assign(new Error('bad field'), { data: { clioStatus: 400 } })
      if (path === '/contacts.json') return { data: [{ id: 1, type: 'Company', name: 'A' }], meta: { paging: { next: 'https://app.clio.com/api/v4/contacts.json?page_token=2' } } }
      if (path.includes('page_token=2')) return { data: [{ id: 2, type: 'Company', name: 'B' }], meta: { paging: {} } }
      if (path === '/relationships.json') throw Object.assign(new Error('nope'), { statusCode: 502, data: { clioStatus: 404 } })
      return { data: [] }
    }
    const data = await readClio(get as any)
    expect(data.contacts.map(c => c.id)).toEqual([1, 2])
    expect(data.notes).toHaveLength(2)
    expect(data.notes[0]).toMatch(/mailing addresses/)
    expect(data.notes[1]).toMatch(/related contacts/)
    expect(data.activities).toEqual([])
    expect(calls.filter(c => c === '/contacts.json')).toHaveLength(2)
  })
})

const USER = { email: 'owner@example.com', name: 'Owner', role: 'owner' as const, passwordHash: 'x' }

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('importing from Clio', () => {
  let db: ReturnType<typeof createDb>
  const clio: ClioData = {
    notes: [],
    contacts: [
      { id: 101, type: 'Company', name: 'Halcyon Robotics, Inc.', primary_email_address: 'ip@halcyon.example', updated_at: '2026-01-05T10:00:00Z' },
      { id: 102, type: 'Person', first_name: 'Dana', last_name: 'Okafor', title: 'General Counsel', company: { id: 101 }, updated_at: '2026-01-05T10:00:00Z' },
      { id: 103, type: 'Company', name: 'Brightline Beverage Co.', updated_at: '2026-01-05T10:00:00Z' },
      { id: 104, type: 'Person', name: '' }
    ],
    matters: [
      { id: 501, display_number: '00012-Halcyon', description: 'HALCYON word mark', status: 'open', billing_method: 'flat', open_date: '2025-03-01', client: { id: 101, name: 'Halcyon Robotics, Inc.' }, practice_area: { id: 1, name: 'Trademark' }, updated_at: '2026-01-05T10:00:00Z' },
      { id: 502, display_number: '00013-Halcyon', description: 'Opposition v. Brightline', status: 'Closed', open_date: '2024-06-01', close_date: '2025-02-01', client: { id: 101 }, updated_at: '2026-01-05T10:00:00Z' },
      { id: 503, display_number: '00014', description: 'No client here', status: 'Pending' },
      { id: 504, display_number: '00015', description: 'Hidden client', status: 'Open', client: { id: 999, name: 'Someone Hidden' } }
    ],
    relationships: [
      { id: 1, description: 'Opposing party', matter: { id: 502 }, contact: { id: 103 } },
      { id: 2, description: '', matter: { id: 501 }, contact: { id: 102 } },
      { id: 3, description: 'Ghost', matter: { id: 777 }, contact: { id: 102 } }
    ]
  }

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    // Already typed in by hand before the import: must be matched, not duplicated.
    await db.insert(contacts).values({ type: 'company', displayName: 'brightline beverage co.', companyName: 'brightline beverage co.', phone: '312-555-0100' })
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('previews without saving anything', async () => {
    const plan = await planImport(db, clio)
    expect(plan.summary.contacts).toEqual({ inClio: 4, create: 2, link: 1, update: 0, unchanged: 0, skip: 1 })
    expect(plan.summary.matters).toMatchObject({ inClio: 4, create: 2, update: 0, unchanged: 0, skip: 2 })
    expect(plan.summary.parties.add).toBe(2)
    expect(plan.summary.problems.map(p => p.reason)).toEqual([
      'It has no name.', 'It has no client in Clio.', 'Its client (Someone Hidden) is not among the contacts Clio sent.'
    ])
    expect(plan.summary.samples.matters[0]).toEqual({ title: 'HALCYON word mark', client: 'Halcyon Robotics, Inc.', status: 'Open' })
    expect(await db.$count(contacts)).toBe(1)
    expect(await db.$count(matters)).toBe(0)
  })

  it('copies contacts, matters and related parties', async () => {
    await db.transaction(async tx => applyImport(tx, await planImport(tx, clio)))
    const all = await db.select().from(contacts)
    expect(all).toHaveLength(3)
    const halcyon = all.find(c => c.clioId === 101)!
    const dana = all.find(c => c.clioId === 102)!
    const brightline = all.find(c => c.clioId === 103)!
    expect(dana).toMatchObject({ companyId: halcyon.id, jobTitle: 'General Counsel', displayName: 'Dana Okafor' })
    expect(brightline).toMatchObject({ displayName: 'brightline beverage co.', phone: '312-555-0100' })

    const ms = await db.select().from(matters).orderBy(matters.number)
    expect(ms.map(m => [m.number, m.title, m.billingMode, m.openedOn, m.closedOn, m.practiceArea])).toEqual([
      // Clio's name-as-number is dropped; matters are numbered here, oldest first.
      ['1', 'Opposition v. Brightline', 'hourly', '2024-06-01', '2025-02-01', null],
      ['2', 'HALCYON word mark', 'flat_fee', '2025-03-01', null, 'Trademark']
    ])
    expect(ms.every(m => m.clientId === halcyon.id)).toBe(true)
    const parties = await db.select().from(matterContacts)
    expect(parties.map(p => p.role).sort()).toEqual(['Opposing party', 'Related party'])
  })

  it('changes nothing when run again, and refreshes only what changed in Clio', async () => {
    const [dana] = await db.select().from(contacts).where(eq(contacts.clioId, 102))
    await db.update(contacts).set({ notes: 'Prefers email' }).where(eq(contacts.id, dana!.id))

    const again = await planImport(db, clio)
    expect(again.summary.contacts).toMatchObject({ create: 0, link: 0, update: 0, unchanged: 3 })
    expect(again.summary.matters).toMatchObject({ create: 0, update: 0, unchanged: 2 })
    expect(again.summary.parties.add).toBe(0)

    const changed: ClioData = {
      ...clio,
      contacts: clio.contacts.map(c => c.id === 102 ? { ...c, title: 'Chief Legal Officer', updated_at: '2026-02-01T10:00:00Z' } : c),
      matters: clio.matters.map(m => m.id === 501 ? { ...m, status: 'Closed', close_date: '2026-01-31', billing_method: 'hourly', updated_at: '2026-02-01T10:00:00Z' } : m)
    }
    const plan = await planImport(db, changed)
    expect(plan.summary.contacts).toMatchObject({ update: 1, unchanged: 2 })
    expect(plan.summary.matters).toMatchObject({ update: 1, unchanged: 1 })
    await db.transaction(tx => applyImport(tx, plan))

    const [after] = await db.select().from(contacts).where(eq(contacts.clioId, 102))
    expect(after).toMatchObject({ jobTitle: 'Chief Legal Officer', notes: 'Prefers email', companyId: dana!.companyId })
    const [m] = await db.select().from(matters).where(eq(matters.clioId, 501))
    expect(m).toMatchObject({ closedOn: '2026-01-31', billingMode: 'flat_fee' })
    expect(await db.$count(contacts)).toBe(3)
    expect(await db.$count(matters)).toBe(2)
  })

  it('numbers a later Clio matter after the ones opened here, and keeps numbers when importing again', async () => {
    const [client] = await db.select().from(contacts).where(eq(contacts.clioId, 101))
    const [first] = await db.select().from(matters).limit(1)
    const number = await db.transaction(tx => nextMatterNumber(tx))
    await db.insert(matters).values({ number, title: 'Typed in by hand', clientId: client!.id, statusId: first!.statusId, openedOn: '2026-01-01' })
    const more = { ...clio, matters: [...clio.matters, { id: 505, display_number: 'Halcyon Robotics, Inc.-General IP', description: 'General IP', status: 'open', client: { id: 101 } }] }
    const plan = await planImport(db, more)
    expect(plan.summary.matters).toMatchObject({ create: 1 })
    await db.transaction(tx => applyImport(tx, plan))
    await db.transaction(async tx => applyImport(tx, await planImport(tx, { ...more, matters: more.matters.map(m => ({ ...m, updated_at: '2026-06-01T00:00:00Z' })) })))
    const all = await db.select({ number: matters.number, title: matters.title }).from(matters)
    expect(all.sort((a, b) => Number(a.number) - Number(b.number)).map(m => `${m.number} ${m.title}`)).toEqual(['1 Opposition v. Brightline', '2 HALCYON word mark', '3 Typed in by hand', '4 General IP'])
  })

  it('copies time and expenses, keeping what was already billed apart', async () => {
    const [user] = await db.insert(users).values(USER).returning()
    const T = '2026-01-05T10:00:00Z'
    const withWork: ClioData = {
      ...clio,
      activities: [
        { id: 901, type: 'TimeEntry', date: '2025-03-04', quantity: 5040, quantity_in_hours: 1.4, rounded_quantity_in_hours: 1.4, price: 425, total: 595, note: 'Draft\u0000 application', billed: true, non_billable: false, matter: { id: 501 }, user: { id: 7, name: 'A' }, updated_at: T },
        { id: 902, type: 'TimeEntry', date: '2025-03-05', quantity: 1800, price: '450.0', note: 'Call with client', billed: false, matter: { id: 501 }, user: { id: 8, name: 'B' }, updated_at: T },
        { id: 903, type: 'TimeEntry', date: '2025-03-06', quantity_in_hours: 0.2, price: 425, non_billable: true, matter: { id: 502 }, user: { id: 7 }, updated_at: T },
        { id: 904, type: 'TimeEntry', date: '2025-03-07', quantity_in_hours: 0, flat_rate: true, price: 1850, matter: { id: 501 }, updated_at: T },
        { id: 905, type: 'TimeEntry', date: '2025-03-08', quantity_in_hours: 1, price: 425, updated_at: T },
        { id: 906, type: 'TimeEntry', date: '2025-03-08', quantity_in_hours: 1, price: 425, matter: { id: 503 }, updated_at: T },
        { id: 911, type: 'ExpenseEntry', date: '2025-03-04', price: 350, total: 350, note: 'USPTO\u0000 filing fee\nClass 9', billed: true, matter: { id: 501 }, expense_category: { id: 1, name: 'Filing fees' }, vendor: { id: 103 }, updated_at: T },
        { id: 912, type: 'ExpenseEntry', date: '2025-03-09', total: '18.25', note: 'Courier', matter: { id: 502 }, updated_at: T },
        { id: 913, type: 'ExpenseEntry', date: '2025-03-09', total: 0, matter: { id: 502 }, updated_at: T }
      ]
    }
    const plan = await planImport(db, withWork)
    expect(plan.summary.time).toEqual({ inClio: 6, create: 3, update: 0, unchanged: 0, skip: 3, addHours: 2.1, addUnbilledHours: 0.5, addUnbilledCents: 22500 })
    expect(plan.summary.expenses).toEqual({ inClio: 3, create: 2, update: 0, unchanged: 0, skip: 1, addCents: 36825, addUnbilledCents: 1825, fromTime: 0 })
    expect(plan.summary.timekeepers).toBe(2)
    expect(plan.summary.problems.filter(p => p.kind === 'time').map(p => p.reason)).toEqual([
      'It is a flat fee with no time recorded. Flat fees come across with bills.', 'It is not on a matter in Clio.', 'Its matter is not being copied.'
    ])
    await expect(db.transaction(tx => applyImport(tx, plan))).rejects.toThrow(/user/)
    await db.transaction(tx => applyImport(tx, plan, user!.id))

    const time = await db.select().from(timeEntries).orderBy(timeEntries.clioId)
    expect(time.map(t => [t.workedOn, t.minutes, t.rateCents, t.billable, t.billedInClio, t.description])).toEqual([
      ['2025-03-04', 84, 42500, true, true, 'Draft application'],
      ['2025-03-05', 30, 45000, true, false, 'Call with client'],
      ['2025-03-06', 12, 42500, false, false, '']
    ])
    expect(time.every(t => t.userId === user!.id)).toBe(true)
    const [brightline] = await db.select().from(contacts).where(eq(contacts.clioId, 103))
    const costs = await db.select().from(expenses).orderBy(expenses.clioId)
    expect(costs[0]!.description).toBe('USPTO filing fee\nClass 9')
    expect(costs.map(c => [c.incurredOn, c.amountCents, c.category, c.vendorId, c.billedInClio])).toEqual([
      ['2025-03-04', 35000, 'Filing fees', brightline!.id, true],
      ['2025-03-09', 1825, null, null, false]
    ])

    const again = await planImport(db, withWork)
    expect(again.summary.time).toMatchObject({ create: 0, unchanged: 3 })
    expect(again.summary.expenses).toMatchObject({ create: 0, unchanged: 2 })
    const billedNow = await planImport(db, { ...withWork, activities: withWork.activities!.map(a => a.id === 902 ? { ...a, billed: true, updated_at: '2026-03-01T00:00:00Z' } : a) })
    expect(billedNow.summary.time).toMatchObject({ update: 1, unchanged: 2 })
    await db.transaction(tx => applyImport(tx, billedNow, user!.id))
    const [t902] = await db.select().from(timeEntries).where(eq(timeEntries.clioId, 902))
    expect(t902!.billedInClio).toBe(true)
    expect(await db.$count(timeEntries)).toBe(3)
  })
  it('treats every kind of Clio cost as an expense, and moves ones an earlier import filed as time', async () => {
    const [user] = await db.select().from(users).limit(1)
    const [m501] = await db.select().from(matters).where(eq(matters.clioId, 501))
    const [m502] = await db.select().from(matters).where(eq(matters.clioId, 502))
    await db.update(matters).set({ billingMode: 'hourly' }).where(eq(matters.id, m501!.id))
    // What the earlier import left behind: costs sitting among the time entries.
    const wrong = { userId: user!.id, minutes: 60, description: 'USPTO fee', billable: true }
    await db.insert(timeEntries).values([
      { ...wrong, matterId: m501!.id, workedOn: '2026-02-01', rateCents: 35000, clioId: 931 },
      { ...wrong, matterId: m501!.id, workedOn: '2026-02-02', rateCents: 2500, clioId: 932 },
      { ...wrong, matterId: m502!.id, workedOn: '2026-02-03', rateCents: 10000, clioId: 933 }
    ])
    const draft = await db.transaction(tx => createDraft(tx, { matterId: m501!.id }, user!.id))
    const other = await db.transaction(tx => createDraft(tx, { matterId: m502!.id }, user!.id))
    const issued = await db.transaction(tx => issueInvoice(tx, other.id, '2026-02-10'))
    const before = draft.totalCents
    const issuedLines = (await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, issued.id))).length

    const T = '2026-01-05T10:00:00Z'
    const cost = { quantity: 1, quantity_in_hours: 1, updated_at: T, billed: false }
    const data: ClioData = {
      ...clio,
      activities: [
        { ...cost, id: 931, type: 'HardCostEntry', date: '2026-02-01', price: 350, total: 350, note: 'USPTO fee', matter: { id: 501 } },
        { ...cost, id: 932, type: 'SoftCostEntry', date: '2026-02-02', price: 25, total: 25, note: 'Copies', matter: { id: 501 } },
        { ...cost, id: 933, type: 'HardCostEntry', date: '2026-02-03', price: 100, total: 100, note: 'On an issued invoice', matter: { id: 502 } },
        { ...cost, id: 934, type: 'HardCostEntry', date: '2026-02-04', price: 60, total: 60, note: 'New cost', matter: { id: 501 } }
      ]
    }
    const plan = await planImport(db, data)
    expect(plan.summary.time.inClio).toBe(0)
    expect(plan.summary.expenses).toMatchObject({ inClio: 4, create: 3, skip: 1, fromTime: 2, addCents: 43500 })
    expect(plan.summary.problems.find(p => p.kind === 'expense')!.reason).toMatch(/issued invoice/)

    await db.transaction(tx => applyImport(tx, plan, user!.id))
    const moved = await db.select().from(expenses).where(eq(expenses.matterId, m501!.id)).orderBy(expenses.clioId)
    expect(moved.filter(e => [931, 932, 934].includes(e.clioId!)).map(e => [e.clioId, e.amountCents, e.kind])).toEqual([[931, 35000, 'hard'], [932, 2500, 'soft'], [934, 6000, 'hard']])
    expect(await db.select().from(timeEntries).where(eq(timeEntries.clioId, 931))).toEqual([])
    expect(await db.select().from(timeEntries).where(eq(timeEntries.clioId, 932))).toEqual([])
    // The draft lost the two mistaken lines; the issued invoice is untouched.
    const [draftNow] = await db.select().from(invoices).where(eq(invoices.id, draft.id))
    expect(draftNow!.totalCents).toBe(before - 35000 - 2500)
    expect(await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, issued.id))).toHaveLength(issuedLines)
    expect(await db.select().from(timeEntries).where(eq(timeEntries.clioId, 933))).toHaveLength(1)

    const again = await planImport(db, data)
    expect(again.summary.expenses).toMatchObject({ create: 0, unchanged: 3, fromTime: 0 })
  })

  it('copies issued invoices with what was paid and what is still owed', async () => {
    const [user] = await db.select().from(users).limit(1)
    const [taken] = await db.select().from(invoices).where(eq(invoices.status, 'issued'))
    const T = '2026-01-05T10:00:00Z'
    const data: ClioData = {
      ...clio,
      activities: [
        { id: 901, type: 'TimeEntry', date: '2025-03-04', quantity_in_hours: 1.4, rounded_quantity_in_hours: 1.4, price: 425, total: 595, note: 'Draft application', billed: true, matter: { id: 501 }, bill: { id: 7001 }, updated_at: T },
        { id: 904, type: 'TimeEntry', date: '2025-03-07', quantity_in_hours: 0, flat_rate: true, price: 1850, total: 1850, note: 'Filing, flat fee', billed: true, matter: { id: 501 }, bill: { id: 7001 }, updated_at: T },
        { id: 911, type: 'ExpenseEntry', date: '2025-03-04', price: 350, total: 350, note: 'USPTO filing fee', billed: true, matter: { id: 501 }, bill: { id: 7001 }, updated_at: T }
      ],
      bills: [
        // Itemized, part paid, with a $100 discount that only shows in the total. No matter named: found from its entries.
        { id: 7001, number: taken!.number, state: 'awaiting_payment', issued_at: '2025-03-31', due_at: '2025-04-30', total: 2695, paid: 500, balance: 2195, client: { id: 101 }, updated_at: T },
        { id: 7002, number: '4002', state: 'paid', issued_at: '2025-01-15', due_at: '2025-02-14', paid_at: '2025-02-01T12:00:00Z', total: '300.0', paid: '300.0', balance: 0, client: { id: 101 }, matters: [{ id: 502 }], updated_at: T },
        { id: 7003, number: '4003', state: 'draft', total: 80, balance: 80, client: { id: 101 }, matters: [{ id: 501 }] },
        { id: 7004, number: '4004', state: 'void', issued_at: '2025-01-20', total: 100, balance: 0, client: { id: 101 }, matters: [{ id: 502 }], updated_at: T },
        { id: 7005, number: '4005', state: 'awaiting_payment', issued_at: '2025-05-01', total: 50, balance: 50, client: { id: 101, name: 'Halcyon Robotics, Inc.' }, updated_at: T }
      ]
    }
    const plan = await planImport(db, data)
    expect(plan.summary.invoices).toEqual({ inClio: 5, create: 3, update: 0, unchanged: 0, skip: 1, notIssued: 1, unpaid: 1, outstandingCents: 219500, paid: 1, void: 1, payments: 2, credits: 0, creditCents: 0, lumped: 0 })
    expect(plan.summary.problems.find(p => p.kind === 'invoice')).toMatchObject({ label: 'Invoice 4005 · Halcyon Robotics, Inc.', reason: 'Clio does not say which of the client\'s matters it is for.' })
    await db.transaction(tx => applyImport(tx, plan, user!.id))

    const [m501] = await db.select().from(matters).where(eq(matters.clioId, 501))
    const copied = await db.select().from(invoices).where(sql`${invoices.clioId} is not null`).orderBy(invoices.clioId)
    // The number was already used here, so the Clio one is kept apart.
    expect(copied.map(i => [i.number, i.status, i.totalCents, i.paidCents, i.issuedOn, i.dueOn])).toEqual([
      [`${taken!.number}-C`, 'issued', 269500, 50000, '2025-03-31', '2025-04-30'],
      ['4002', 'paid', 30000, 30000, '2025-01-15', '2025-02-14'],
      ['4004', 'void', 10000, 0, '2025-01-20', null]
    ])
    expect(copied[0]!.matterId).toBe(m501!.id)
    const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, copied[0]!.id)).orderBy(invoiceLines.date, invoiceLines.amountCents)
    expect(lines.map(l => [l.kind, l.amountCents, l.minutes, !!l.timeEntryId, !!l.expenseId, l.clioBalancing])).toEqual([
      ['expense', 35000, null, false, true, false],
      ['time', 59500, 84, true, false, false],
      ['flat_fee', 185000, null, false, false, false],
      ['adjustment', -10000, null, false, false, true]
    ])
    const [t901] = await db.select().from(timeEntries).where(eq(timeEntries.clioId, 901))
    expect(t901!.invoiceId).toBe(copied[0]!.id)
    const paid = await db.select().from(payments).where(eq(payments.fromClio, true)).orderBy(payments.amountCents)
    expect(paid.map(p => [p.amountCents, p.receivedOn])).toEqual([[30000, '2025-02-01'], [50000, '2026-01-05']])

    // Nothing changes on a second run; a payment made in Clio since then comes across on a third.
    expect((await planImport(db, data)).summary.invoices).toMatchObject({ create: 0, update: 0, unchanged: 3 })
    const later = { ...data, bills: data.bills!.map(b => b.id === 7001 ? { ...b, state: 'paid', paid: 2695, balance: 0, paid_at: '2026-02-02T09:00:00Z', updated_at: '2026-02-02T09:00:00Z' } : b) }
    const next = await planImport(db, later)
    expect(next.summary.invoices).toMatchObject({ create: 0, update: 1, unchanged: 2, paid: 1 })
    await db.transaction(tx => applyImport(tx, next, user!.id))
    const [now7001] = await db.select().from(invoices).where(eq(invoices.clioId, 7001))
    expect(now7001).toMatchObject({ status: 'paid', paidCents: 269500, totalCents: 269500 })
    expect(await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, now7001!.id))).toHaveLength(4)

    // Once a payment is recorded here, Clio no longer overrides the invoice.
    const [i4002] = await db.select().from(invoices).where(eq(invoices.clioId, 7002))
    await db.insert(payments).values({ invoiceId: i4002!.id, receivedOn: '2026-03-01', amountCents: 100, method: 'check' })
    const kept = await planImport(db, { ...data, bills: data.bills!.map(b => b.id === 7002 ? { ...b, updated_at: '2026-04-01T00:00:00Z' } : b) })
    expect(kept.invoices.find(s => s.clioId === 7002)!.action).toBe('kept')
  })

  it('a cost changed in Clio changes its unpaid bill with it, and leaves one with a payment alone', async () => {
    const [user] = await db.select().from(users).limit(1)
    const [vendor] = await db.select().from(contacts).where(eq(contacts.clioId, 103))
    const at = (id: number, total: number, updated_at: string) => ({ id, type: 'HardCostEntry', date: '2025-04-01', total, note: 'Associate invoice', matter: { id: 501 }, vendor: { id: 103 }, updated_at })
    const copy = async (total: number, updated: string) => {
      const plan = await planImport(db, { ...clio, activities: [at(981, total, updated), at(982, total, updated)] })
      await db.transaction(tx => applyImport(tx, plan, user!.id))
    }
    await copy(100, '2026-01-05T10:00:00Z')
    const cost = async (clioId: number) => (await db.select().from(expenses).where(eq(expenses.clioId, clioId)))[0]!
    const bill = async (clioId: number) => db.transaction(async tx => billForExpense(tx, (await cost(clioId)).id, { number: null, dueOn: null, accountId: null }, user!.id))
    const open = await bill(981)
    const partPaid = await bill(982)
    expect(open.vendorId).toBe(vendor!.id)
    await db.update(bills).set({ paidCents: 5000 }).where(eq(bills.id, partPaid.id))
    await copy(120, '2026-02-05T10:00:00Z')
    const total = async (id: string) => (await db.select().from(bills).where(eq(bills.id, id)))[0]!.totalCents
    expect((await cost(981)).amountCents).toBe(12000)
    expect(await total(open.id)).toBe(12000)
    expect(await total(partPaid.id)).toBe(10000)
  })
})
