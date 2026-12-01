/** Trust money and the books, against a real Postgres database (TEST_DATABASE_URL). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, invoices, journalEntries, journalLines, matterStatuses, matters, payments, timeEntries, trustReconciliationItems, trustReconciliations, trustTransactions, users } from '../server/db/schema'
import { completeReconciliation, discardReconciliation, listReconciliations, loadReconciliation, startReconciliation, updateReconciliation } from '../server/utils/reconciliation'
import { reconciliationFigures } from '../shared/trust'
import { createDraft, issueInvoice, recalcInvoice } from '../server/utils/billing'
import { accountBalances, firmToday, postEntry, recentEntries } from '../server/utils/ledger'
import { payInvoiceFromTrust, postPaymentEntry, recordTrust, removePayment, reverseTrust, trustBalance, trustBalances, trustEntries } from '../server/utils/trust'

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('trust ledger', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let a: string
  let b: string
  let invoiceId: string
  const today = firmToday()
  const dep = (matterId: string, amountCents: number, date = '2026-11-02') =>
    db.transaction(tx => recordTrust(tx, { matterId, kind: 'deposit', date, amountCents, party: 'Halcyon Robotics', method: 'check', reference: '1042', memo: 'Advance for filing fees' }, userId))
  const pay = (matterId: string, amountCents: number, date = '2026-11-05') =>
    db.transaction(tx => recordTrust(tx, { matterId, kind: 'disbursement', date, amountCents, party: 'USPTO', method: 'ach', memo: 'Filing fee' }, userId))
  const balanceOf = async (key: string) => (await accountBalances(db)).find(x => x.systemKey === key)!.balanceCents

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const [client] = await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon Robotics, Inc.', companyName: 'Halcyon Robotics, Inc.' }).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const base = { clientId: client!.id, statusId: status!.id, openedOn: '2026-11-01', billingMode: 'hourly' as const, hourlyRateCents: 40000 }
    const ms = await db.insert(matters).values([{ ...base, number: '1', title: 'Opposition' }, { ...base, number: '2', title: 'Application' }]).returning()
    a = ms[0]!.id
    b = ms[1]!.id
    await db.insert(timeEntries).values({ matterId: a, userId, rateCents: 40000, workedOn: '2026-11-03', minutes: 60, description: 'Draft' })
    invoiceId = await db.transaction(async (tx) => {
      const draft = await createDraft(tx, { matterId: a }, userId)
      return (await issueInvoice(tx, draft.id, '2026-11-10')).id
    })
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('keeps a separate balance for each matter and books both sides', async () => {
    await dep(a, 100000)
    await dep(b, 25000)
    await pay(a, 35000)
    expect(await trustBalance(db, a)).toBe(65000)
    expect(await trustBalance(db, b)).toBe(25000)
    expect(await balanceOf('trust_bank')).toBe(90000)
    expect(await balanceOf('client_trust_funds')).toBe(90000)
    const rows = await trustBalances(db)
    expect(rows.map(r => [r.matterTitle, r.balanceCents])).toEqual([['Application', 25000], ['Opposition', 65000]])
  })

  it('refuses to pay out more than the matter holds, even when another matter has money', async () => {
    await expect(pay(b, 25001)).rejects.toThrow(/holds \$250\.00/)
    expect(await trustBalance(db, b)).toBe(25000)
  })

  it('refuses a back-dated payment that would overdraw the matter on that day', async () => {
    // Matter B's only deposit is dated 2 November.
    await expect(pay(b, 10000, '2026-11-01')).rejects.toThrow(/below zero/)
    expect(await trustBalance(db, b)).toBe(25000)
    expect(await balanceOf('trust_bank')).toBe(90000)
  })

  it('refuses a future date', async () => {
    await expect(dep(a, 100, '2999-01-01')).rejects.toThrow(/future/)
  })

  it('the database itself refuses an overdraft, an edit and a delete', async () => {
    const [entry] = await db.select().from(trustTransactions).where(eq(trustTransactions.matterId, b)).limit(1)
    await expect(db.insert(trustTransactions).values({ matterId: b, clientId: entry!.clientId, kind: 'disbursement', date: today, amountCents: -99999, journalEntryId: entry!.journalEntryId })).rejects.toThrow()
    await expect(db.update(trustTransactions).set({ amountCents: 1 }).where(eq(trustTransactions.id, entry!.id))).rejects.toThrow()
    await expect(db.delete(trustTransactions).where(eq(trustTransactions.id, entry!.id))).rejects.toThrow()
    await expect(db.delete(journalLines).where(eq(journalLines.entryId, entry!.journalEntryId))).rejects.toThrow()
  })

  it('the database refuses a journal entry that does not balance', async () => {
    const accounts = await accountBalances(db)
    await expect(db.transaction(async (tx) => {
      const [e] = await tx.insert(journalEntries).values({ date: today, memo: 'lopsided', source: 'manual' }).returning()
      await tx.insert(journalLines).values([
        { entryId: e!.id, accountId: accounts[0]!.id, debitCents: 500 },
        { entryId: e!.id, accountId: accounts[1]!.id, creditCents: 400 }
      ])
    })).rejects.toThrow()
    await expect(db.transaction(tx => postEntry(tx, { date: today, memo: 'x', source: 'manual', userId, lines: [{ account: 'trust_bank', debitCents: 5 }, { account: 'fee_income', creditCents: 4 }] }))).rejects.toThrow(/balance/)
  })

  it('pays an invoice from trust: trust down, operating up, invoice paid', async () => {
    await expect(db.transaction(tx => payInvoiceFromTrust(tx, invoiceId, { receivedOn: '2026-11-12', amountCents: 70000 }, userId))).rejects.toThrow(/only \$650\.00/)
    await db.transaction(async (tx) => {
      await payInvoiceFromTrust(tx, invoiceId, { receivedOn: '2026-11-12', amountCents: 40000 }, userId)
      await recalcInvoice(tx, invoiceId)
    })
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, invoiceId))
    expect(inv!.status).toBe('paid')
    expect(await trustBalance(db, a)).toBe(25000)
    expect(await balanceOf('trust_bank')).toBe(50000)
    expect(await balanceOf('client_trust_funds')).toBe(50000)
    expect(await balanceOf('operating_bank')).toBe(40000)
    expect(await balanceOf('fee_income')).toBe(40000)
  })

  it('removing that payment returns the money to trust and reopens the invoice', async () => {
    const [p] = await db.select().from(payments).where(eq(payments.invoiceId, invoiceId))
    const [txn] = await db.select().from(trustTransactions).where(eq(trustTransactions.id, p!.trustTransactionId!))
    await expect(db.transaction(tx => reverseTrust(tx, txn!.id, 'oops', userId))).rejects.toThrow(/Remove the payment/)
    const { invoice } = await db.transaction(tx => removePayment(tx, p!.id, userId))
    expect(invoice.status).toBe('issued')
    expect(invoice.paidCents).toBe(0)
    expect(await trustBalance(db, a)).toBe(65000)
    expect(await balanceOf('operating_bank')).toBe(0)
    expect(await balanceOf('fee_income')).toBe(0)
    expect(await balanceOf('trust_bank')).toBe(90000)
  })

  it('an ordinary payment is booked and unbooked', async () => {
    const pid = await db.transaction(async (tx) => {
      const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId))
      const journalEntryId = await postPaymentEntry(tx, { invoiceId, date: '2026-11-15', amountCents: 15000, label: 'invoice 1001', matterId: inv!.matterId, clientId: inv!.clientId }, userId)
      const [p] = await tx.insert(payments).values({ invoiceId, receivedOn: '2026-11-15', amountCents: 15000, method: 'check', journalEntryId }).returning()
      await recalcInvoice(tx, invoiceId)
      return p!.id
    })
    expect(await balanceOf('operating_bank')).toBe(15000)
    await db.transaction(tx => removePayment(tx, pid, userId))
    expect(await balanceOf('operating_bank')).toBe(0)
    expect(await trustBalance(db, a)).toBe(65000)
  })

  it('reverses a mistaken entry once, keeping both rows, and not when the money is spent', async () => {
    const wrong = await dep(b, 5000, '2026-11-20')
    const undo = await db.transaction(tx => reverseTrust(tx, wrong.id, 'Entered on the wrong matter', userId))
    expect(undo.amountCents).toBe(-5000)
    expect(await trustBalance(db, b)).toBe(25000)
    await expect(db.transaction(tx => reverseTrust(tx, wrong.id, 'again', userId))).rejects.toThrow(/already/)
    await expect(db.transaction(tx => reverseTrust(tx, undo.id, 'undo the undo', userId))).rejects.toThrow(/cannot itself/)

    // Matter B's 250.00 deposit cannot be reversed after 200.00 of it has been paid out.
    await pay(b, 20000, '2026-11-21')
    const [first] = await db.select().from(trustTransactions).where(eq(trustTransactions.matterId, b)).orderBy(trustTransactions.date, trustTransactions.createdAt).limit(1)
    await expect(db.transaction(tx => reverseTrust(tx, first!.id, 'bounced', userId))).rejects.toThrow(/below zero/)
    expect(await trustBalance(db, b)).toBe(5000)
  })

  it('lists entries newest first with a running balance and reversal marks', async () => {
    const rows = await trustEntries(db, { matterId: b, limit: 50 })
    expect(rows[0]!.balanceCents).toBe(5000)
    expect(rows.at(-1)!.balanceCents).toBe(25000)
    expect(rows.filter(r => r.reversedById).length).toBe(1)
    expect(rows.filter(r => r.kind === 'reversal').length).toBe(1)
  })

  it('the books always balance and agree with the trust ledger', async () => {
    const accounts = await accountBalances(db)
    expect(accounts.reduce((n, x) => n + x.debitCents, 0)).toBe(accounts.reduce((n, x) => n + x.creditCents, 0))
    const held = (await trustBalances(db)).reduce((n, r) => n + r.balanceCents, 0)
    expect(held).toBe(70000)
    expect(await balanceOf('trust_bank')).toBe(held)
    expect(await balanceOf('client_trust_funds')).toBe(held)
    expect((await recentEntries(db)).every(e => e.lines.reduce((n, l) => n + l.debitCents - l.creditCents, 0) === 0)).toBe(true)
  })
})

suite('trust reconciliation', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let m: string
  const ids: Record<string, string> = {}

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const [client] = await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon', companyName: 'Halcyon' }).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [matter] = await db.insert(matters).values({ clientId: client!.id, statusId: status!.id, openedOn: '2026-10-01', number: '1', title: 'Opposition' }).returning()
    m = matter!.id
    const add = (key: string, kind: 'deposit' | 'disbursement', date: string, amountCents: number) => db.transaction(async (tx) => {
      ids[key] = (await recordTrust(tx, { matterId: m, kind, date, amountCents, party: 'x', method: 'check', memo: key }, userId)).id
    })
    await add('d1', 'deposit', '2026-10-05', 100000)
    await add('p1', 'disbursement', '2026-10-20', 30000)
    await add('p2', 'disbursement', '2026-10-30', 5000) // check not yet presented at month end
    await add('d2', 'deposit', '2026-11-03', 20000) // next month
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('works out the figures from statement, outstanding items and ledger', () => {
    const f = reconciliationFigures({ statementCents: 70000, outstanding: [-5000, 2000], bookCents: 67000, ledgerCents: 67000, booksCents: 67000 })
    expect(f).toMatchObject({ outstandingInCents: 2000, outstandingOutCents: 5000, adjustedBankCents: 67000, differenceCents: 0, agrees: true })
    expect(reconciliationFigures({ statementCents: 70000, outstanding: [], bookCents: 67000, ledgerCents: 67000, booksCents: 67000 }).agrees).toBe(false)
  })

  let october: string
  it('reconciles a month with an outstanding check and refuses to complete while it differs', async () => {
    october = (await db.transaction(tx => startReconciliation(tx, { statementDate: '2026-10-31', statementBalanceCents: 70000 }, userId))).id
    await expect(db.transaction(tx => startReconciliation(tx, { statementDate: '2026-11-30', statementBalanceCents: 0 }, userId))).rejects.toThrow(/already in progress/)
    let view = await loadReconciliation(db, october)
    expect(view.entries.map(e => e.memo)).toEqual(['d1', 'p1', 'p2'])
    expect(view.bookCents).toBe(65000)
    expect(view.differenceCents).toBe(100000 - 30000 - 5000 + 70000 - 65000)
    await expect(db.transaction(tx => completeReconciliation(tx, october))).rejects.toThrow(/still differ/)

    // A tick on an entry after the statement date is ignored.
    await db.transaction(tx => updateReconciliation(tx, october, { cleared: { ids: [ids.d1!, ids.p1!, ids.d2!], on: true } }))
    view = await loadReconciliation(db, october)
    expect(view.entries.filter(e => e.cleared).map(e => e.memo)).toEqual(['d1', 'p1'])
    expect(view).toMatchObject({ outstandingInCents: 0, outstandingOutCents: 5000, adjustedBankCents: 65000, ledgerCents: 65000, booksCents: 65000, differenceCents: 0, agrees: true })
    expect(view.matters).toEqual([expect.objectContaining({ matterTitle: 'Opposition', balanceCents: 65000 })])

    const done = await db.transaction(tx => completeReconciliation(tx, october))
    expect(done.status).toBe('completed')
  })

  it('a completed reconciliation is fixed, in the app and in the database', async () => {
    await expect(db.transaction(tx => updateReconciliation(tx, october, { statementBalanceCents: 1 }))).rejects.toThrow(/complete/)
    await expect(db.transaction(tx => discardReconciliation(tx, october))).rejects.toThrow(/complete/)
    await expect(db.update(trustReconciliations).set({ statementBalanceCents: 1 }).where(eq(trustReconciliations.id, october))).rejects.toThrow()
    await expect(db.delete(trustReconciliationItems).where(eq(trustReconciliationItems.reconciliationId, october))).rejects.toThrow()
    const view = await loadReconciliation(db, october)
    expect(view.entries.map(e => e.memo)).toEqual(['d1', 'p1'])
    expect(view.outstanding.map((e: any) => e.memo)).toEqual(['p2'])
    expect(view.agrees).toBe(true)
  })

  it('the next month starts from what was left outstanding', async () => {
    await expect(db.transaction(tx => startReconciliation(tx, { statementDate: '2026-10-31', statementBalanceCents: 0 }, userId))).rejects.toThrow(/already reconciled through/)
    const nov = (await db.transaction(tx => startReconciliation(tx, { statementDate: '2026-11-30', statementBalanceCents: 85000 }, userId))).id
    let view = await loadReconciliation(db, nov)
    expect(view.entries.map(e => e.memo)).toEqual(['p2', 'd2'])
    await db.transaction(tx => updateReconciliation(tx, nov, { cleared: { ids: [ids.p2!, ids.d2!], on: true } }))
    await db.transaction(tx => updateReconciliation(tx, nov, { cleared: { ids: [ids.d2!], on: false } }))
    view = await loadReconciliation(db, nov)
    expect(view).toMatchObject({ outstandingInCents: 20000, adjustedBankCents: 105000, bookCents: 85000, agrees: false })
    await db.transaction(tx => discardReconciliation(tx, nov))
    expect((await listReconciliations(db)).map(r => r.status)).toEqual(['completed'])
  })
})

describe('report PDF', () => {
  it('draws a one-page report without spilling onto a second page', async () => {
    const { readFileSync } = await import('node:fs')
    const { renderReportPdf } = await import('../server/utils/reportPdf')
    const fonts = { regular: readFileSync('server/assets/fonts/sans-400.woff'), bold: readFileSync('server/assets/fonts/sans-600.woff') }
    const pdf = await renderReportPdf({
      firmName: 'Jacover Law', title: 'Client trust ledger', subtitle: 'Halcyon · Opposition',
      sections: [
        { facts: [{ label: 'Balance', value: '$650.00', bold: true }] },
        { columns: [{ label: 'DATE', width: 20 }, { label: 'ENTRY', width: 60 }, { label: 'AMOUNT', width: 20, align: 'right' }], rows: [['11/2/2026', 'Deposit', '$1,000.00']], total: ['Total', '', '$1,000.00'] }
      ],
      footer: 'Printed today.'
    }, fonts)
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length).toBe(1)
  })
})
