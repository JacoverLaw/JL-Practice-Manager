/** Paying invoices online through Confido, against a real Postgres database and a stand-in for Confido's API. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, invoices, journalEntries, ledgerAccounts, matterStatuses, matters, paymentLinks, payments, users } from '../server/db/schema'
import { createDraft, issueInvoice, loadInvoice } from '../server/utils/billing'
import { accountTotals } from '../server/utils/accounting'
import { candidatesFor, unmatchedBookLines } from '../server/utils/bank'
import { cancelPaymentLink, ensurePaymentLink, syncOnlinePayments, type ConfidoApi } from '../server/utils/confido'
import { postPaymentEntry } from '../server/utils/trust'
import { fillBody, mergeValues } from '../server/utils/invoiceEmail'
import { putSetting } from '../server/utils/settings'
import { ConfidoSettings, payLinkLine } from '../shared/onlinePayments'
import { textToHtml } from '../server/utils/mailer'
import { InvoiceSettings } from '../shared/invoiceSettings'

let next = 1
/** Remembers what was asked of it and answers like Confido would. */
function fakeConfido() {
  const calls: { query: string, variables: any }[] = []
  const links = new Map<string, { id: string, url: string, amount: number }>()
  const txns: any[] = []
  const api: ConfidoApi = async (query, variables = {}) => {
    calls.push({ query, variables })
    if (query.includes('clientsList')) return { clientsList: { clients: [] } } as any
    if (query.includes('addClient')) return { addClient: { id: `client_${next++}` } } as any
    if (query.includes('paymentLinkCreate')) {
      const id = `pl_${next++}`
      const link = { id, url: `https://pay.example/${id}`, amount: variables.input.amounts[0].amount }
      links.set(id, link)
      return { paymentLinkCreate: { paymentLink: { id, url: link.url, status: 'unpaid' } } } as any
    }
    if (query.includes('paymentLinkUpdate')) {
      const link = links.get(variables.input.id)!
      link.amount = variables.input.amounts[0].amount
      return { paymentLinkUpdate: { paymentLink: { id: link.id, url: link.url, status: 'unpaid' } } } as any
    }
    if (query.includes('paymentLinkDelete')) {
      links.delete(variables.id)
      return { paymentLinkDelete: { id: variables.id, success: true } } as any
    }
    if (query.includes('transactionsList')) {
      const mine = txns.filter(t => variables.links.includes(t.paymentLink.id))
      return { transactionsList: { total: mine.length, transactions: mine } } as any
    }
    throw new Error(`unexpected query: ${query}`)
  }
  const pay = (linkId: string, t: Partial<{ id: string, amountProcessed: number, surchargeAmount: number, status_v2: string, paymentMethod: string, createdOn: string, depositId: string | null }>) => {
    const row = { id: `txn_${next++}`, amountProcessed: 0, surchargeAmount: 0, status_v2: 'PENDING', paymentMethod: 'ACH', createdOn: '2026-12-05T16:00:00Z', depositId: null, payerName: 'Pat Client', paymentLink: { id: linkId }, ...t }
    txns.push(row)
    return row
  }
  return { api, calls, links, txns, pay }
}

describe('pay links in emails', () => {
  const link = 'https://pay.confidolegal.com/paylink/44269e43-61bd-4c9e-96ac-ad3b70c97252'
  it('shows the line added under the instructions as a large button, without the address', () => {
    const html = textToHtml(`Hello\n\n${payLinkLine(link)}\n\nThanks`, { color: '#c2410c' })
    expect(html).toContain(`<a href="${link}" style="display:inline-block;background:#c2410c`)
    expect(html).toContain('>Pay invoice online</a>')
    expect(html).not.toContain('Pay online by card or bank transfer:')
    expect(html.split(link)).toHaveLength(2)
  })
  it('turns a link inside other text into a small button and keeps the rest escaped', () => {
    const html = textToHtml(`Invoice 1042 (A & B): $10.00 · ${link}\nInvoice 1043: $5.00`)
    expect(html).toContain(`A &amp; B): $10.00 · <a href="${link}"`)
    expect(html).toContain('>Pay online</a><br>Invoice 1043')
  })
  it('leaves other addresses as text', () => {
    expect(textToHtml('See https://example.com/x')).not.toContain('<a ')
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

const SETTINGS = ConfidoSettings.parse({ environment: 'sandbox', operatingBankAccountId: 'ba_operating' })

suite('online payments', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let clientId: string
  let statusId: string
  let n = 0
  const bal = async (code: string) => (await accountTotals(db)).find(a => a.code === code)!.balanceCents

  /** An issued flat-fee invoice for `cents`. */
  async function invoiceFor(cents: number) {
    n++
    const [m] = await db.insert(matters).values({ clientId, statusId, openedOn: '2026-11-01', number: `OP-${n}`, title: `Application ${n}`, billingMode: 'flat_fee', flatFeeCents: cents }).returning()
    const draft = await db.transaction(tx => createDraft(tx, { matterId: m!.id }, userId))
    return await db.transaction(tx => issueInvoice(tx, draft.id, '2026-12-01'))
  }

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const [client] = await db.insert(contacts).values({ type: 'person', displayName: 'Pat Client', firstName: 'Pat', lastName: 'Client', email: 'pat@example.com' }).returning()
    clientId = client!.id
    statusId = (await db.select().from(matterStatuses).limit(1))[0]!.id
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('marks Bank and merchant fees as the account card fees offset', async () => {
    const [fees] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, '6050'))
    expect(fees!.systemKey).toBe('merchant_fees')
  })

  it('makes one link per invoice for the balance, into the operating account, adding the client at Confido once', async () => {
    const f = fakeConfido()
    const inv = await invoiceFor(150000)
    const link = await ensurePaymentLink(db, f.api, SETTINGS, inv.id, userId)
    expect(link).toMatchObject({ status: 'open', amountCents: 150000 })
    const create = f.calls.find(c => c.query.includes('paymentLinkCreate'))!.variables.input
    expect(create).toMatchObject({ amounts: [{ amount: 150000, bankAccountId: 'ba_operating' }], partialPaymentAllowed: true, paymentMethodsAllowed: ['ACH', 'CREDIT', 'DEBIT'], surchargeEnabled: false, memo: `Invoice ${inv.number}` })
    expect(f.calls.find(c => c.query.includes('addClient'))!.variables.input).toMatchObject({ clientName: 'Pat Client', externalId: clientId, email: 'pat@example.com', firstName: 'Pat' })
    // Asking again changes nothing.
    const again = await ensurePaymentLink(db, f.api, SETTINGS, inv.id, userId)
    expect(again.id).toBe(link.id)
    expect(f.calls.filter(c => c.query.includes('paymentLinkCreate'))).toHaveLength(1)
    // The client is not added at Confido a second time for the next invoice.
    await ensurePaymentLink(db, f.api, SETTINGS, (await invoiceFor(1000)).id, userId)
    expect(f.calls.filter(c => c.query.includes('addClient'))).toHaveLength(1)
    // The invoice now carries the address, for the email and the PDF.
    const d = await loadInvoice(db, inv.id)
    expect(d.paymentLink?.url).toBe(link.url)
  })

  it('refuses drafts, paid invoices and a missing operating account', async () => {
    const f = fakeConfido()
    const inv = await invoiceFor(5000)
    await expect(ensurePaymentLink(db, f.api, ConfidoSettings.parse({}), inv.id, userId)).rejects.toThrow(/Choose the Confido account/)
    await db.update(invoices).set({ paidCents: 5000, status: 'paid' }).where(eq(invoices.id, inv.id))
    await expect(ensurePaymentLink(db, f.api, SETTINGS, inv.id, userId)).rejects.toThrow(/already paid/)
  })

  it('records a bank-transfer payment once, in the books, and closes the link when the invoice is paid', async () => {
    const f = fakeConfido()
    const inv = await invoiceFor(200000)
    const link = await ensurePaymentLink(db, f.api, SETTINGS, inv.id, userId)
    const t = f.pay(link.externalId, { amountProcessed: 200000, status_v2: 'PENDING' })
    const bankBefore = await bal('1000')
    const r = await syncOnlinePayments(db, f.api, SETTINGS, null)
    expect(r.recorded).toEqual([{ invoiceNumber: inv.number, amountCents: 200000 }])
    const [p] = await db.select().from(payments).where(eq(payments.onlineTransactionId, t.id))
    expect(p).toMatchObject({ amountCents: 200000, method: 'ach', receivedOn: '2026-12-05' })
    expect(p!.journalEntryId).toBeTruthy()
    expect(await bal('1000') - bankBefore).toBe(200000)
    const after = await loadInvoice(db, inv.id)
    expect(after.invoice.status).toBe('paid')
    // Paid in full, so the link is closed as paid (not deleted at Confido: money came through it).
    expect(after.paymentLink).toMatchObject({ status: 'paid' })
    expect(f.calls.some(c => c.query.includes('paymentLinkDelete'))).toBe(false)
    // Checking again records nothing more.
    expect((await syncOnlinePayments(db, f.api, SETTINGS, null)).recorded).toEqual([])
    expect(await db.$count(payments, eq(payments.invoiceId, inv.id))).toBe(1)
  })

  it('puts the whole processed amount on the invoice, and only notes the card fee the client paid on top', async () => {
    const f = fakeConfido()
    const inv = await invoiceFor(100000)
    const link = await ensurePaymentLink(db, f.api, { ...SETTINGS, passCardFee: true }, inv.id, userId)
    expect(f.calls.find(c => c.query.includes('paymentLinkCreate'))!.variables.input.surchargeEnabled).toBe(true)
    const feesBefore = await bal('6050')
    const bankBefore = await bal('1000')
    f.pay(link.externalId, { amountProcessed: 100000, surchargeAmount: 3000, paymentMethod: 'CREDIT', status_v2: 'SUCCESSFUL' })
    await syncOnlinePayments(db, f.api, SETTINGS, null)
    const d = await loadInvoice(db, inv.id)
    expect(d.invoice).toMatchObject({ paidCents: 100000, status: 'paid' })
    expect(d.payments[0]).toMatchObject({ method: 'card', amountCents: 100000 })
    expect(d.payments[0]!.notes).toMatch(/\$30\.00 card fee/)
    expect(await bal('1000') - bankBefore).toBe(100000)
    expect(await bal('6050') - feesBefore).toBe(0)
  })

  it('follows the balance after a part payment by check, and drops a link nobody used', async () => {
    const f = fakeConfido()
    const inv = await invoiceFor(80000)
    const link = await ensurePaymentLink(db, f.api, SETTINGS, inv.id, userId)
    // A check for part of it comes in and is recorded by hand.
    await db.transaction(async (tx) => {
      const journalEntryId = await postPaymentEntry(tx, { invoiceId: inv.id, date: '2026-12-03', amountCents: 30000, label: 'check', matterId: inv.matterId, clientId: inv.clientId }, userId)
      await tx.insert(payments).values({ invoiceId: inv.id, receivedOn: '2026-12-03', amountCents: 30000, method: 'check', journalEntryId })
      const { recalcInvoice } = await import('../server/utils/billing')
      await recalcInvoice(tx, inv.id)
    })
    await syncOnlinePayments(db, f.api, SETTINGS, null)
    expect(f.links.get(link.externalId)!.amount).toBe(50000)
    expect((await loadInvoice(db, inv.id)).paymentLink).toMatchObject({ amountCents: 50000, status: 'open' })
    // Turned off by hand: nothing was paid through it, so it is removed at Confido too.
    const off = await cancelPaymentLink(db, f.api, inv.id)
    expect(off?.status).toBe('cancelled')
    expect(f.links.has(link.externalId)).toBe(false)
  })

  it('records a part payment online and asks for the rest on the same link', async () => {
    const f = fakeConfido()
    const inv = await invoiceFor(60000)
    const link = await ensurePaymentLink(db, f.api, SETTINGS, inv.id, userId)
    f.pay(link.externalId, { amountProcessed: 20000 })
    await syncOnlinePayments(db, f.api, SETTINGS, null)
    // Link total stays what was paid through it plus what is still owed.
    expect(f.links.get(link.externalId)!.amount).toBe(60000)
    expect((await loadInvoice(db, inv.id)).invoice).toMatchObject({ paidCents: 20000, status: 'issued' })
  })

  it('skips failed payments and flags one returned after it was recorded, without undoing it', async () => {
    const f = fakeConfido()
    const inv = await invoiceFor(40000)
    const link = await ensurePaymentLink(db, f.api, SETTINGS, inv.id, userId)
    f.pay(link.externalId, { amountProcessed: 40000, status_v2: 'ERROR' })
    await syncOnlinePayments(db, f.api, SETTINGS, null)
    expect((await loadInvoice(db, inv.id)).invoice.paidCents).toBe(0)
    const good = f.pay(link.externalId, { amountProcessed: 40000, status_v2: 'PENDING' })
    await syncOnlinePayments(db, f.api, SETTINGS, null)
    expect((await loadInvoice(db, inv.id)).invoice.status).toBe('paid')
    good.status_v2 = 'RETURNED'
    const r = await syncOnlinePayments(db, f.api, SETTINGS, null)
    expect(r.problems[0]).toMatch(/returned by the bank/)
    const d = await loadInvoice(db, inv.id)
    expect(d.invoice.paidCents).toBe(40000)
    expect(d.paymentLink!.problem).toMatch(/\$400\.00 online payment/)
    // Flagged once only.
    expect((await syncOnlinePayments(db, f.api, SETTINGS, null)).problems).toEqual([])
  })

  it('enters a payment made in a closed period on the first open day, and says so', async () => {
    const f = fakeConfido()
    const inv = await invoiceFor(70000)
    const link = await ensurePaymentLink(db, f.api, SETTINGS, inv.id, userId)
    // 5 AM UTC on January 1 is still December 31 in Chicago.
    f.pay(link.externalId, { amountProcessed: 70000, createdOn: '2027-01-01T05:00:00Z' })
    await putSetting(db, 'books', { lockedThrough: '2026-12-31' })
    try {
      const r = await syncOnlinePayments(db, f.api, SETTINGS, null)
      expect(r.recorded).toEqual([{ invoiceNumber: inv.number, amountCents: 70000 }])
      const d = await loadInvoice(db, inv.id)
      expect(d.invoice.status).toBe('paid')
      expect(d.payments[0]).toMatchObject({ receivedOn: '2027-01-01' })
      expect(d.payments[0]!.notes).toMatch(/paid December 31, 2026/)
      const [entry] = await db.select().from(journalEntries).where(eq(journalEntries.id, d.payments[0]!.journalEntryId!))
      expect(entry!.date).toBe('2027-01-01')
      expect(r.problems).toEqual([expect.stringMatching(/\$700\.00 online payment of December 31, 2026/)])
      expect(d.paymentLink!.problem).toBe(r.problems[0])
    }
    finally {
      await putSetting(db, 'books', { lockedThrough: null })
    }
  })

  it('reports a payment it cannot record, leaves its link alone, and still records the others', async () => {
    const f = fakeConfido()
    const bad = await invoiceFor(50000)
    const good = await invoiceFor(60000)
    const badLink = await ensurePaymentLink(db, f.api, SETTINGS, bad.id, userId)
    const goodLink = await ensurePaymentLink(db, f.api, SETTINGS, good.id, userId)
    // Too large for the database to hold, so saving it fails.
    f.pay(badLink.externalId, { id: 'txn_bad', amountProcessed: 3_000_000_000 })
    f.pay(goodLink.externalId, { amountProcessed: 60000 })
    await db.update(invoices).set({ paidCents: 10000 }).where(eq(invoices.id, bad.id))
    const r = await syncOnlinePayments(db, f.api, SETTINGS, null)
    expect(r.recorded).toEqual([{ invoiceNumber: good.number, amountCents: 60000 }])
    expect(r.problems).toEqual([expect.stringContaining(`Invoice ${bad.number}`)])
    expect(r.problems[0]).toMatch(/txn_bad/)
    expect(f.links.get(badLink.externalId)!.amount).toBe(50000)
  })

  it('offers payments Confido paid out in one deposit as one match for the bank line', async () => {
    const f = fakeConfido()
    const a = await invoiceFor(12300)
    const b = await invoiceFor(45600)
    const la = await ensurePaymentLink(db, f.api, SETTINGS, a.id, userId)
    const lb = await ensurePaymentLink(db, f.api, SETTINGS, b.id, userId)
    f.pay(la.externalId, { amountProcessed: 12300, status_v2: 'DEPOSITED', depositId: 'dep_1', createdOn: '2026-12-08T15:00:00Z' })
    f.pay(lb.externalId, { amountProcessed: 45600, status_v2: 'FUNDS_IN_TRANSIT', createdOn: '2026-12-08T17:00:00Z' })
    await syncOnlinePayments(db, f.api, SETTINGS, null)
    // The second one's deposit id arrives on a later check.
    f.txns.at(-1)!.depositId = 'dep_1'
    f.txns.at(-1)!.status_v2 = 'DEPOSITED'
    await syncOnlinePayments(db, f.api, SETTINGS, null)
    const [operating] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, '1000'))
    const lines = await unmatchedBookLines(db, operating!.id)
    const found = candidatesFor({ postedOn: '2026-12-10', amountCents: 57900 }, lines)
    const together = found.find(c => c.together)
    expect(together?.together).toHaveLength(2)
    expect(found.filter(c => c.exact)).toHaveLength(1)
  })

  it('puts the link in emails under the payment instructions, and never in a receipt', async () => {
    const f = fakeConfido()
    const inv = await invoiceFor(9900)
    const link = await ensurePaymentLink(db, f.api, SETTINGS, inv.id, userId)
    const d = await loadInvoice(db, inv.id)
    const settings = InvoiceSettings.parse({ text: { paymentInstructions: 'Checks payable to the firm.' } })
    const values = mergeValues(d, settings, '2026-12-02')
    expect(values.pay_link).toBe(link.url)
    expect(fillBody('Hi\n\n{{payment_instructions}}\n\nThanks', values, 'invoice')).toBe(`Hi\n\nPay online by card or bank transfer: ${link.url}\n\nChecks payable to the firm.\n\nThanks`)
    expect(fillBody('Pay here: {{pay_link}}\n\n{{payment_instructions}}', values, 'reminder')).toBe(`Pay here: ${link.url}\n\nChecks payable to the firm.`)
    expect(fillBody('Hi', values, 'invoice')).toBe(`Hi\n\nPay online by card or bank transfer: ${link.url}`)
    expect(fillBody('Thanks {{pay_link}}', values, 'receipt')).toBe('Thanks')
    // Once the link is closed, nothing is added.
    await db.update(paymentLinks).set({ status: 'cancelled' }).where(eq(paymentLinks.id, link.id))
    expect(fillBody('Hi', mergeValues(await loadInvoice(db, inv.id), settings, '2026-12-02'), 'invoice')).toBe('Hi')
  })
})
