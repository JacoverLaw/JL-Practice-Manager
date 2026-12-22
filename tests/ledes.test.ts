/** LEDES files: the format itself, and codes kept on real invoices (TEST_DATABASE_URL). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, expenses, invoiceLines, invoices, matterStatuses, matters, timeEntries, users } from '../server/db/schema'
import { createDraft, issueInvoice, loadInvoice, updateLine, voidInvoice, writeOffInvoice } from '../server/utils/billing'
import { exportLedes, loadLedesInvoice, saveLedes } from '../server/utils/ledes'
import { putSetting } from '../server/utils/settings'
import { LEDES_LAYOUT, LedesUpdate, defaultTimekeeper, ledesFile, ledesRows, ledesText, splitAddress, suggestClientId, type LedesInvoice, type LedesLine } from '../shared/ledes'

const keeper = { id: 'AJ', lastName: 'Arnsley', firstName: 'Robert', classification: 'PT' }
const line = (l: Partial<LedesLine>): LedesLine => ({ id: 'x', kind: 'time', date: '2026-11-03', description: 'Work', minutes: 60, rateCents: 45000, amountCents: 45000, taskCode: 'TR310', activityCode: 'A103', expenseCode: null, timekeeper: keeper, ...l })
const invoice = (lines: LedesLine[], more: Partial<LedesInvoice> = {}): LedesInvoice => ({
  number: '1042', status: 'issued', issuedOn: '2026-12-01', billedCents: lines.reduce((n, l) => n + l.amountCents, 0) - (more.discountCents ?? 0),
  discountCents: 0, discountNote: null, matterNumber: '42', matterTitle: 'HALCYON word mark', clientMatterId: 'HR-778',
  clientName: 'Halcyon Robotics, Inc.', clientAddress: '100 Sample Street\nSuite 400\nChicago, IL 60601',
  client: { format: '1998B', clientId: 'HALCYON', clientTaxId: '', flatFeeAs: 'IF' },
  firm: { id: '12-3456789', name: 'Example Firm', address: '1 Main St\nChicago, IL 60602' }, lines, ...more
})
const errors = (i: LedesInvoice) => ledesRows(i).problems.filter(p => p.level === 'error').map(p => p.message)
const warnings = (i: LedesInvoice) => ledesRows(i).problems.filter(p => p.level === 'warning').map(p => p.message)
/** Reads a file back the way a portal does. */
function parse(content: string) {
  const lines = content.split('\r\n').slice(0, -1)
  expect(lines.every(l => l.endsWith('[]'))).toBe(true)
  const [header, names, ...rows] = lines.map(l => l.slice(0, -2))
  const fields = names!.split('|')
  return { header, fields, rows: rows.map((r) => {
    const cells = r.split('|')
    expect(cells).toHaveLength(fields.length)
    return Object.fromEntries(fields.map((f, i) => [f, cells[i]!]))
  }) }
}
/** The sums a portal checks on every file. */
function checkSums(rows: Record<string, string>[]) {
  for (const r of rows) {
    const units = Number(r['LINE_ITEM_NUMBER_OF_UNITS']) * Number(r['LINE_ITEM_UNIT_COST'] || 0)
    expect(Math.round((units + Number(r['LINE_ITEM_ADJUSTMENT_AMOUNT'])) * 100)).toBe(Math.round(Number(r['LINE_ITEM_TOTAL']) * 100))
  }
  expect(rows.reduce((n, r) => n + Math.round(Number(r['LINE_ITEM_TOTAL']) * 100), 0)).toBe(Math.round(Number(rows[0]!['INVOICE_TOTAL']) * 100))
}

describe('LEDES text', () => {
  it('stays on one line of ASCII without the format\'s own marks', () => {
    expect(ledesText('Review “mark” – client’s\nreply | file[]')).toBe('Review "mark" - client\'s reply / file()')
    expect(ledesText('Café HALCYON™ ½ hour')).toBe('Cafe HALCYON(TM) 1/2 hour')
    expect(ledesText('商標')).toBe('??')
  })
  it('splits a US address and leaves others alone', () => {
    expect(splitAddress('100 Sample Street\nSuite 400\nChicago, IL 60601')).toEqual({ line1: '100 Sample Street', line2: 'Suite 400', city: 'Chicago', state: 'IL', postcode: '60601', country: 'USA' })
    expect(splitAddress('1 Fleet Street\nLondon EC2A 2EG')).toMatchObject({ line1: '1 Fleet Street', line2: 'London EC2A 2EG', city: '', country: '' })
    expect(splitAddress(null)).toMatchObject({ line1: '', postcode: '' })
  })
  it('starts from names nobody has set up', () => {
    expect(defaultTimekeeper('Ann B Lee')).toEqual({ id: 'ABL', lastName: 'Lee', firstName: 'Ann B', classification: 'PT' })
    expect(defaultTimekeeper('Owner')).toMatchObject({ id: 'O', lastName: 'Owner', firstName: '' })
    expect(suggestClientId('Halcyon Robotics, Inc.')).toBe('HALCYONROBOT')
  })
})

describe('LEDES files', () => {
  it('writes 1998B in the published field order', () => {
    const inv = invoice([line({ minutes: 90, amountCents: 67500 }), line({ kind: 'expense', minutes: null, rateCents: null, amountCents: 35000, expenseCode: 'E129', description: 'USPTO filing fee', timekeeper: null })])
    const { rows, problems } = ledesRows(inv)
    expect(problems).toEqual([])
    expect(ledesFile('1998B', rows)).toBe([
      'LEDES1998B[]',
      'INVOICE_DATE|INVOICE_NUMBER|CLIENT_ID|LAW_FIRM_MATTER_ID|INVOICE_TOTAL|BILLING_START_DATE|BILLING_END_DATE|INVOICE_DESCRIPTION|LINE_ITEM_NUMBER|EXP/FEE/INV_ADJ_TYPE|LINE_ITEM_NUMBER_OF_UNITS|LINE_ITEM_ADJUSTMENT_AMOUNT|LINE_ITEM_TOTAL|LINE_ITEM_DATE|LINE_ITEM_TASK_CODE|LINE_ITEM_EXPENSE_CODE|LINE_ITEM_ACTIVITY_CODE|TIMEKEEPER_ID|LINE_ITEM_DESCRIPTION|LAW_FIRM_ID|LINE_ITEM_UNIT_COST|TIMEKEEPER_NAME|TIMEKEEPER_CLASSIFICATION|CLIENT_MATTER_ID[]',
      '20261201|1042|HALCYON|42|1025.00|20261103|20261103|For services rendered: HALCYON word mark|1|F|1.50|0.00|675.00|20261103|TR310||A103|AJ|Work|12-3456789|450.00|Arnsley, Robert|PT|HR-778[]',
      '20261201|1042|HALCYON|42|1025.00|20261103|20261103|For services rendered: HALCYON word mark|2|E|1|0.00|350.00|20261103||E129|||USPTO filing fee|12-3456789|350.00|||HR-778[]',
      ''
    ].join('\r\n'))
  })
  it('writes 1998BI with 52 fields and no tax', () => {
    const inv = invoice([line({})])
    inv.client.format = '1998BI'
    const { header, fields, rows } = parse(ledesFile('1998BI', ledesRows(inv).rows))
    expect(header).toBe('LEDES98BI V2')
    expect(fields).toHaveLength(52)
    expect(LEDES_LAYOUT['1998B'].fields).toHaveLength(24)
    expect(rows[0]).toMatchObject({ INVOICE_NET_TOTAL: '450.00', INVOICE_TAX_TOTAL: '0.00', INVOICE_CURRENCY: 'USD', TIMEKEEPER_LAST_NAME: 'Arnsley', CLIENT_CITY: 'Chicago', CLIENT_ADDRESS_2: 'Suite 400', LAW_FIRM_COUNTRY: 'USA', LINE_ITEM_TAX_TOTAL: '0.00', ACCOUNT_TYPE: 'O' })
    checkSums(rows)
  })
  it('adds up with odd minutes, line discounts, flat fees, credits and an invoice discount', () => {
    const inv = invoice([
      line({ minutes: 50, amountCents: 37500 }),
      line({ minutes: 60, amountCents: 40000 }),
      line({ minutes: 60, rateCents: null, amountCents: 30000 }),
      line({ kind: 'flat_fee', date: null, minutes: null, rateCents: null, amountCents: 185000, description: 'Application' }),
      line({ kind: 'adjustment', date: null, minutes: null, rateCents: null, amountCents: -5000, description: 'Courtesy credit', timekeeper: null })
    ], { discountCents: 10000 })
    for (const flatFeeAs of ['IF', 'F'] as const) {
      inv.client.flatFeeAs = flatFeeAs
      expect(errors(inv)).toEqual([])
      const { rows } = parse(ledesFile('1998B', ledesRows(inv).rows))
      checkSums(rows)
      expect(rows.map(r => r['LINE_ITEM_NUMBER'])).toEqual(['1', '2', '3', '4', '5', '6'])
      expect(rows[0]).toMatchObject({ 'LINE_ITEM_NUMBER_OF_UNITS': '0.83', 'LINE_ITEM_ADJUSTMENT_AMOUNT': '1.50' })
      expect(rows[1]).toMatchObject({ 'LINE_ITEM_UNIT_COST': '450.00', 'LINE_ITEM_ADJUSTMENT_AMOUNT': '-50.00' })
      expect(rows[3]).toMatchObject(flatFeeAs === 'IF'
        ? { 'EXP/FEE/INV_ADJ_TYPE': 'IF', 'LINE_ITEM_ADJUSTMENT_AMOUNT': '1850.00', 'TIMEKEEPER_ID': '' }
        : { 'EXP/FEE/INV_ADJ_TYPE': 'F', 'LINE_ITEM_UNIT_COST': '1850.00', 'TIMEKEEPER_ID': 'AJ', 'LINE_ITEM_TASK_CODE': 'TR310' })
      expect(rows[5]).toMatchObject({ 'EXP/FEE/INV_ADJ_TYPE': 'IF', 'LINE_ITEM_TOTAL': '-100.00', 'LINE_ITEM_DESCRIPTION': 'Discount' })
    }
  })
  it('says what a portal would turn down', () => {
    const good = [line({})]
    expect(errors(invoice(good, { status: 'draft', number: null, issuedOn: null }))).toEqual([expect.stringContaining('Issue the invoice first')])
    expect(errors(invoice(good, { status: 'void' }))).toEqual(['This invoice is void.'])
    expect(errors(invoice(good, { firm: { id: '', name: '', address: '' } }))).toEqual([expect.stringContaining('tax ID')])
    expect(errors(invoice([line({ kind: 'expense' })]))).toEqual(['1 expense has no expense code.'])
    expect(errors(invoice(good, { billedCents: 1 }))).toEqual([expect.stringContaining('add up')])
    expect(errors(invoice(good, { clientMatterId: 'x'.repeat(21) }))).toHaveLength(1)
    expect(warnings(invoice([line({ taskCode: null, description: '商標' })], { clientMatterId: '' }))).toHaveLength(3)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('LEDES on real invoices', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  const ids: Record<string, string> = {}

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Robert Arnsley', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const cs = await db.insert(contacts).values(['Halcyon Robotics, Inc.', 'Other Client LLC'].map(n => ({ type: 'company' as const, displayName: n, companyName: n }))).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const ms = await db.insert(matters).values(cs.flatMap((c, i) => [1, 2].map(n => ({ clientId: c.id, statusId: status!.id, openedOn: '2026-11-01', number: `${i}${n}`, title: `Matter ${i}${n}`, hourlyRateCents: 45000 })))).returning()
    for (const m of ms) {
      await db.insert(timeEntries).values({ matterId: m.id, userId, workedOn: '2026-11-03', minutes: 90, rateCents: 45000, description: 'Draft application' })
      await db.insert(expenses).values({ matterId: m.id, userId, incurredOn: '2026-11-04', amountCents: 35000, description: 'Fee', category: 'USPTO filing fee' })
      ids[m.number] = (await db.transaction(tx => createDraft(tx, { matterId: m.id }, userId))).id
    }
    await putSetting(db, 'invoice', { ledes: { firmId: '12-3456789' } })
  })
  afterAll(async () => {
    await db.$client.end()
  })
  const save = (id: string, change: (i: LedesInvoice) => void) => db.transaction(async (tx) => {
    const i = await loadLedesInvoice(tx, id)
    change(i)
    await saveLedes(tx, id, LedesUpdate.parse(i))
  })
  const issue = (id: string) => db.transaction(tx => issueInvoice(tx, id, '2026-12-01'))

  it('will not export a draft, but keeps codes chosen on one', async () => {
    await save(ids['01']!, (i) => {
      expect(i.lines.map(l => l.expenseCode)).toEqual([null, 'E129'])
      i.lines[0]!.taskCode = 'TR310'
      i.clientMatterId = 'HR-778'
      i.client.clientId = 'HAL'
    })
    await expect(exportLedes(db, [ids['01']!])).rejects.toThrow('Issue the invoice first')
    await issue(ids['01']!)
    const { rows } = parse((await exportLedes(db, [ids['01']!])).content)
    expect(rows[0]).toMatchObject({ LINE_ITEM_TASK_CODE: 'TR310', CLIENT_MATTER_ID: 'HR-778', CLIENT_ID: 'HAL', TIMEKEEPER_NAME: 'Arnsley, Robert', TIMEKEEPER_ID: 'RA', INVOICE_TOTAL: '1025.00' })
    checkSums(rows)
  })
  it('codes an issued invoice without touching its amounts, and keeps the client\'s details for the next one', async () => {
    await issue(ids['02']!)
    const before = await loadInvoice(db, ids['02']!)
    await save(ids['02']!, (i) => {
      expect(i.client.clientId).toBe('HAL')
      i.lines[0]!.taskCode = 'OWN-1'
    })
    const after = await loadInvoice(db, ids['02']!)
    expect(after.invoice).toEqual(before.invoice)
    expect(after.lines[0]!.taskCode).toBe('OWN-1')
    await expect(db.transaction(tx => updateLine(tx, ids['02']!, after.lines[0]!.id, { minutes: 5 }))).rejects.toThrow()
  })
  it('puts several invoices of one client in a file, never two clients', async () => {
    const file = await exportLedes(db, [ids['02']!, ids['01']!])
    const { rows } = parse(file.content)
    expect(rows.map(r => [r['INVOICE_NUMBER'], r['LINE_ITEM_NUMBER']])).toEqual([['1001', '1'], ['1001', '2'], ['1002', '1'], ['1002', '2']])
    expect(file.filename).toBe('LEDES1998B-1001-to-1002.txt')
    await issue(ids['11']!)
    await expect(exportLedes(db, [ids['01']!, ids['11']!])).rejects.toThrow('one client')
  })
  it('bills the original amount after a write-off, and nothing once void', async () => {
    await db.transaction(tx => writeOffInvoice(tx, ids['01']!, { amountCents: 2500, reason: 'Courtesy', date: '2026-12-05' }, userId))
    expect(parse((await exportLedes(db, [ids['01']!])).content).rows[0]).toMatchObject({ INVOICE_TOTAL: '1025.00' })
    await db.transaction(tx => voidInvoice(tx, ids['11']!, 'Wrong client'))
    await expect(exportLedes(db, [ids['11']!])).rejects.toThrow('void')
  })
  it('refuses lines from another invoice', async () => {
    const [other] = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, ids['12']!)).limit(1)
    await expect(save(ids['02']!, i => i.lines[0]!.id = other!.id)).rejects.toThrow('changed')
    expect((await db.select().from(invoices).where(eq(invoices.id, ids['12']!)))[0]!.status).toBe('draft')
  })
})
