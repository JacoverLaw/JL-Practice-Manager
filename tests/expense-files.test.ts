/** Receipts kept with expenses, and filling an expense in from one. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, expenseFiles, expenses, matterStatuses, matters, users } from '../server/db/schema'
import { attachExpenseFiles, scanExpenseFile, sniffType, storeExpenseFile, type DocumentReader } from '../server/utils/expenseFiles'
import { matchVendor, toExpenseScan, type ScannedExpense } from '../shared/expenseFiles'
import { expenseBillBlock } from '../shared/bills'

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF')
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(32)])
const blank: ScannedExpense = { isExpenseDocument: true, vendorName: null, documentDate: null, totalAmount: null, currency: null, description: null, category: null, invoiceNumber: null, dueDate: null, alreadyPaid: null, matterReference: null }

describe('reading a scan', () => {
  it('knows a file by its first bytes, not its name', () => {
    expect(sniffType(PDF)).toBe('application/pdf')
    expect(sniffType(PNG)).toBe('image/png')
    expect(sniffType(Buffer.from('<html>'))).toBeNull()
  })
  it('keeps dollar amounts, leaves other currencies for a person, and drops bad dates', () => {
    expect(toExpenseScan({ ...blank, totalAmount: 1250, currency: 'USD', documentDate: '2026-11-30' }, null)).toMatchObject({ amountCents: 125000, incurredOn: '2026-11-30', foreignCurrency: null })
    expect(toExpenseScan({ ...blank, totalAmount: 99.99, currency: 'eur', documentDate: '30/11/2026' }, null)).toMatchObject({ amountCents: null, foreignCurrency: 'EUR', foreignAmount: 99.99, incurredOn: null })
    expect(toExpenseScan({ ...blank, isExpenseDocument: false }, null).notAnExpense).toBe(true)
  })
  it('matches a vendor name to a contact, preferring vendors and refusing to guess between two', () => {
    const people = [
      { id: 'a', displayName: 'FedEx', isVendor: false },
      { id: 'b', displayName: 'Federal Express Corporation', isVendor: true },
      { id: 'c', displayName: 'Corsearch, Inc.', isVendor: true },
      { id: 'd', displayName: 'Smith Legal', isVendor: false },
      { id: 'e', displayName: 'Smith Partners', isVendor: false }
    ]
    expect(matchVendor('Federal Express Corp.', people)).toBe('b')
    expect(matchVendor('CORSEARCH INC', people)).toBe('c')
    expect(matchVendor('Smith', people)).toBeNull()
    expect(matchVendor(null, people)).toBeNull()
  })
  it('says why an expense cannot become a bill', () => {
    const none = { billStatus: null, fromClio: false, fromBank: false, fromBillPayment: false }
    expect(expenseBillBlock(none)).toBeNull()
    expect(expenseBillBlock({ ...none, fromBank: true })).toMatch(/bank or card/)
    expect(expenseBillBlock({ ...none, fromClio: true })).toMatch(/Clio/)
    expect(expenseBillBlock({ ...none, billStatus: 'open' })).toMatch(/accounts payable/)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('expense files', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let matter: string
  let vendor: string

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const people = await db.insert(contacts).values([
      { type: 'company', displayName: 'Corsearch, Inc.', companyName: 'Corsearch, Inc.', isVendor: true },
      { type: 'company', displayName: 'Halcyon Robotics', companyName: 'Halcyon Robotics' }
    ]).returning()
    vendor = people[0]!.id
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [m] = await db.insert(matters).values({ clientId: people[1]!.id, statusId: status!.id, openedOn: '2026-10-01', number: '0001', title: 'HALCYON word mark', billingMode: 'hourly' }).returning()
    matter = m!.id
  })
  afterAll(async () => {
    await db?.$client.end()
  })

  it('keeps a file, refuses one that is not a PDF or photo, and ties waiting files to the expense when it is saved', async () => {
    await expect(storeExpenseFile(db, { fileName: 'x.pdf', data: Buffer.from('<html>'), expenseId: null }, userId)).rejects.toThrow(/PDF or a photo/)
    const f = await storeExpenseFile(db, { fileName: 'search "report".pdf', data: PDF, expenseId: null }, userId)
    expect(f).toMatchObject({ contentType: 'application/pdf', sizeBytes: PDF.length, fileName: 'search _report_.pdf' })

    const [exp] = await db.insert(expenses).values({ matterId: matter, userId, incurredOn: '2026-11-30', amountCents: 45000, description: 'Search', vendorId: vendor }).returning()
    await db.transaction(tx => attachExpenseFiles(tx, exp!.id, [f.id]))
    expect((await db.select().from(expenseFiles).where(eq(expenseFiles.id, f.id)))[0]!.expenseId).toBe(exp!.id)
    // A file already on an expense cannot be claimed by another.
    const [other] = await db.insert(expenses).values({ matterId: matter, userId, incurredOn: '2026-11-30', amountCents: 100, description: 'Other' }).returning()
    await expect(db.transaction(tx => attachExpenseFiles(tx, other!.id, [f.id]))).rejects.toThrow(/another expense/)

    // Deleting the expense takes its files with it.
    await db.delete(expenses).where(eq(expenses.id, exp!.id))
    expect(await db.$count(expenseFiles, eq(expenseFiles.id, f.id))).toBe(0)
  })

  it('clears out files never saved with an expense after a day', async () => {
    const old = await storeExpenseFile(db, { fileName: 'old.png', data: PNG, expenseId: null }, userId)
    await db.update(expenseFiles).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(expenseFiles.id, old.id))
    await storeExpenseFile(db, { fileName: 'new.png', data: PNG, expenseId: null }, userId)
    expect(await db.$count(expenseFiles, eq(expenseFiles.id, old.id))).toBe(0)
  })

  it('fills in an expense from what the scanner read, matching the vendor to a contact', async () => {
    const f = await storeExpenseFile(db, { fileName: 'invoice.pdf', data: PDF, expenseId: null }, userId)
    let seen: string | null = null
    const reader: DocumentReader = async ({ contentType }) => {
      seen = contentType
      return { ...blank, vendorName: 'CORSEARCH INC', documentDate: '2026-11-28', totalAmount: 450, currency: 'USD', description: 'Full trademark search, HALCYON', category: 'Search report', invoiceNumber: 'INV-2291', dueDate: '2026-12-28', alreadyPaid: false, matterReference: 'Your ref 0001' }
    }
    const r = await scanExpenseFile(db, f.id, reader)
    expect(seen).toBe('application/pdf')
    expect(r).toMatchObject({ vendorId: vendor, amountCents: 45000, incurredOn: '2026-11-28', category: 'Search report', invoiceNumber: 'INV-2291', dueOn: '2026-12-28', alreadyPaid: false })
  })
})
