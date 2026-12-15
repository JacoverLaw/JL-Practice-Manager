/** Paying vendor bills: fees split from the payment, and paying through BILL against a stand-in BILL server. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bills, contacts, expenses, journalLines, ledgerAccounts, matterStatuses, matters, users, vendorPaymentOrders } from '../server/db/schema'
import { accountTotals } from '../server/utils/accounting'
import { importBankFile, listBankTransactions, matchToBooks, undoTxn } from '../server/utils/bank'
import { loadBill, payBill, payBills, removeBillPayment, saveBill } from '../server/utils/bills'
import { billComSession, cancelBillPayment, createBillVendor, finishTrust, loadBillCom, methodOf, saveBillCom, discoverBillPayments, releaseFromBill, sendBillPayment, sendBillPayments, sendBillToBill, syncVendorPayments } from '../server/utils/billcom'
import { putSetting } from '../server/utils/settings'
import { BillInput } from '../shared/bills'
import { BillSettings, PaymentFees, allocateFee, billPaymentState, feeDescription, feeFor } from '../shared/vendorPayments'

describe('payment fees', () => {
  it('works out a fee from a flat amount, a percentage and a cap', () => {
    const f = PaymentFees.parse({})
    expect(feeFor(f.bank.ach, 50000)).toBe(250)
    expect(feeFor(f.bank.same_day_ach, 100000)).toBe(1000)
    expect(feeFor(f.bank.same_day_ach, 900000)).toBe(2500)
    expect(feeFor(f.bill.check, 1)).toBe(199)
    expect(feeFor(f.bank.check, 50000)).toBe(0)
  })
  it('passes a matter line\'s share to the matter, the rest to the firm, cent for cent', () => {
    expect(allocateFee([{ amountCents: 30000, matterId: 'm' }, { amountCents: 10000, matterId: null }], 2500, true))
      .toEqual([{ matterId: 'm', cents: 1875 }, { matterId: null, cents: 625 }])
    expect(allocateFee([{ amountCents: 1, matterId: 'a' }, { amountCents: 1, matterId: 'b' }, { amountCents: 1, matterId: null }], 100, true)
      .reduce((n, p) => n + p.cents, 0)).toBe(100)
    expect(allocateFee([{ amountCents: 30000, matterId: 'm' }], 2500, false)).toEqual([{ matterId: null, cents: 2500 }])
    expect(allocateFee([{ amountCents: 30000, matterId: null }], 2500, true)).toEqual([{ matterId: null, cents: 2500 }])
    expect(allocateFee([{ amountCents: 30000, matterId: 'm' }], 0, true)).toEqual([])
  })
  it('reads BILL\'s statuses', () => {
    expect(billPaymentState('SCHEDULED')).toBe('scheduled')
    expect(billPaymentState('WAITING_ON_APPROVAL')).toBe('scheduled')
    expect(billPaymentState('PROCESSED')).toBe('out')
    expect(billPaymentState('CLEARED')).toBe('out')
    expect(billPaymentState('DISBURSEMENT_FAILED_VENDOR_BANK_REJECTED')).toBe('failed')
    expect(billPaymentState('FUNDING_FAILED_VOIDED')).toBe('canceled')
    expect(billPaymentState('CANCELED')).toBe('canceled')
    expect(methodOf('ACH')).toBe('ach')
    expect(methodOf('INTERNATIONAL')).toBe('intl_wire')
    expect(methodOf('INTERNATIONAL_WIRE')).toBe('intl_wire')
    expect(methodOf('PAPER_CHECK')).toBe('check')
    expect(methodOf(null)).toBe('other')
    expect(feeDescription('intl_wire', 'Müller GmbH', '1042')).toBe('International wire fee, Müller GmbH invoice 1042')
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

/** Just enough of BILL's v3 API to pay a bill and report on it. */
function standIn() {
  const state = {
    logins: [] as any[],
    vendors: new Map<string, any>(),
    bills: new Map<string, any>(),
    payments: new Map<string, any>(),
    trusted: false,
    bulk: [] as any[],
    n: 0
  }
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', c => raw += c)
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      const path = (req.url ?? '').replace(/^\/connect/, '')
      if (path === '/v3/login') {
        state.logins.push(body)
        if (body.password !== 'pw') return send(400, [{ code: 'BDC_1101', message: 'Username and password do not match' }])
        return send(200, { sessionId: `s${++state.n}`, organizationId: body.organizationId, userId: 'u1', trusted: body.rememberMeId === 'remember-1' })
      }
      if (req.headers.sessionid == null) return send(401, [{ code: 'BDC_1109', message: 'Session is invalid. Please log in.' }])
      if (path === '/v3/funding-accounts/banks?max=100') return send(200, { results: [{ id: 'bac01', bankName: 'Chase', nameOnAccount: 'Jacover Law', accountNumber: '000123456789', status: 'VERIFIED' }] })
      if (path === '/v3/mfa/challenge') return send(200, { challengeId: 'ch1' })
      if (path === '/v3/mfa/challenge/validate') return body.token === '123456' ? send(200, { rememberMeId: 'remember-1' }) : send(400, [{ code: 'BDC_1300', message: 'Invalid token' }])
      if (path === '/v3/vendors' && req.method === 'POST') {
        const v = { id: `009v${++state.n}`, ...body, billCurrency: 'USD', bankAccountStatus: 'NET_LINKED_ACCOUNT', archived: false }
        state.vendors.set(v.id, v)
        return send(201, v)
      }
      const vendor = path.match(/^\/v3\/vendors\/([^/?]+)$/)
      if (vendor) return state.vendors.has(vendor[1]!) ? send(200, state.vendors.get(vendor[1]!)) : send(404, [{ code: 'BDC_1121', message: 'Not found' }])
      if (path === '/v3/bills' && req.method === 'POST') {
        const b = { id: `00n${++state.n}`, ...body }
        state.bills.set(b.id, b)
        return send(201, b)
      }
      const billPath = path.match(/^\/v3\/bills\/([^/?]+)(\/archive)?$/)
      if (billPath) {
        const b = state.bills.get(billPath[1]!)
        if (!b) return send(404, [{ code: 'BDC_1121', message: 'Bill not found' }])
        if (billPath[2]) {
          if ([...state.payments.values()].some(p => p.billId === b.id && p.singleStatus === 'SCHEDULED')) return send(400, [{ code: 'BDC_1200', message: 'Bill has a scheduled payment' }])
          b.archived = true
        }
        return send(200, b)
      }
      if (path.startsWith('/v3/payments?')) {
        const q = new URL(`http://x${path}`).searchParams
        const vendorId = /^vendorId:eq:(.+)$/.exec(q.get('filters') ?? '')?.[1]
        return send(200, { results: [...state.payments.values()].filter(p => !vendorId || p.vendorId === vendorId).reverse() })
      }
      if (path.startsWith('/v3/payments/options')) return send(200, { fundingOptions: { banks: [{ id: 'bac01', available: true, fee: 0, processDate: '2026-12-03', deliveryDate: '2026-12-04' }] } })
      if (path === '/v3/payments' && req.method === 'POST') {
        const p = { id: `stp${++state.n}`, ...body, disbursementType: 'ACH', status: 'SCHEDULED', singleStatus: 'SCHEDULED', confirmationNumber: `P${state.n}` }
        state.payments.set(p.id, p)
        return send(201, p)
      }
      if (path === '/v3/payments/bulk' && req.method === 'POST') {
        // A vendor set to combine payments gets one payment for all their bills; otherwise one each.
        const vendorOf = (billId: string) => state.bills.get(billId)?.vendorId
        const combine = body.fundingAccount?.vendorId && state.vendors.get(body.fundingAccount.vendorId)?.combinePayments
        const groups: any[][] = combine ? [body.payments] : body.payments.map((x: any) => [x])
        const made = groups.map((g) => {
          const p = { id: `stp${++state.n}`, vendorId: vendorOf(g[0].billId), amount: g.reduce((n: number, x: any) => n + x.amount, 0), processDate: body.processDate,
            billPayments: g.map((x: any) => ({ id: `blp${++state.n}`, billId: x.billId, amount: x.amount })), disbursementType: 'ACH', status: 'SCHEDULED', singleStatus: 'SCHEDULED', confirmationNumber: `P${state.n}` }
          state.payments.set(p.id, p)
          return p
        })
        state.bulk.push(body)
        return send(201, { payments: made })
      }
      const cancel = path.match(/^\/v3\/payments\/([^/]+)\/cancel$/)
      if (cancel) {
        state.payments.get(cancel[1]!).singleStatus = 'CANCELED'
        return send(200, {})
      }
      const payment = path.match(/^\/v3\/payments\/([^/?]+)$/)
      if (payment) return send(200, state.payments.get(payment[1]!))
      send(404, [{ code: 'BDC_1121', message: `No stand-in for ${req.method} ${path}` }])
    })
  })
  return { server, state }
}

suite('vendor payments', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let checking: string
  let vendor: string
  let matter: string
  let server: Server
  let bill: ReturnType<typeof standIn>['state']
  const acct: Record<string, string> = {}
  const balance = async (code: string) => (await accountTotals(db)).find(a => a.code === code)!.balanceCents
  const enter = (lines: BillInput['lines'], number = 'INV-1') =>
    db.transaction(tx => saveBill(tx, null, BillInput.parse({ vendorId: vendor, billedOn: '2026-11-01', number, lines }), userId)).then(r => r.bill)

  beforeAll(async () => {
    process.env.NUXT_SECRETS_KEY ||= randomBytes(32).toString('base64')
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    for (const a of await db.select().from(ledgerAccounts)) acct[a.code] = a.id
    checking = (await db.select().from(bankAccounts)).find(b => b.kind === 'checking')!.id
    const people = await db.insert(contacts).values([
      { type: 'company', displayName: 'Müller Patentanwälte', companyName: 'Müller Patentanwälte', address: 'Leopoldstr. 1, München' },
      { type: 'company', displayName: 'Halcyon Robotics, Inc.', companyName: 'Halcyon Robotics, Inc.' }
    ]).returning()
    vendor = people[0]!.id
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [m] = await db.insert(matters).values({ clientId: people[1]!.id, statusId: status!.id, openedOn: '2026-10-01', number: '0001', title: 'EU trademark', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    matter = m!.id

    const s = standIn()
    server = s.server
    bill = s.state
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    process.env.JLPM_BILL_URL = `http://127.0.0.1:${port}/connect`
  })
  afterAll(async () => {
    delete process.env.JLPM_BILL_URL
    server?.close()
    await db?.$client.end()
  })

  it('a wire paid at the bank splits the fee: the matter\'s share billable as its own line, on its own bank line', async () => {
    const b = await enter([
      { accountId: acct['1300']!, description: 'EUIPO filing by local counsel', amountCents: 30000, matterId: matter },
      { accountId: acct['6100']!, description: 'General advice', amountCents: 10000, matterId: null }
    ])
    const { payment, journalEntryId } = await db.transaction(tx => payBill(tx, b.id, { paidOn: '2026-11-10', amountCents: 40000, bankAccountId: checking, reference: null, method: 'intl_wire', feeCents: 4000 }, userId))
    expect(payment).toMatchObject({ method: 'intl_wire', feeCents: 4000 })
    // 30000 to the matter's advance, 3000 of the fee with it; 1000 of the fee is the firm's.
    expect(await balance('1300')).toBe(33000)
    expect(await balance('6100')).toBe(10000)
    expect(await balance('6050')).toBe(1000)
    expect(await balance('1000')).toBe(-44000)
    const bankSide = await db.select().from(journalLines).where(sql`${journalLines.entryId} = ${journalEntryId} and ${journalLines.creditCents} > 0`)
    expect(bankSide.map(l => l.creditCents).sort()).toEqual([4000, 40000])
    const costs = await db.select().from(expenses).where(eq(expenses.matterId, matter))
    expect(costs.map(c => [c.amountCents, c.description, c.billable]).sort()).toEqual([
      [3000, 'International wire fee, Müller Patentanwälte invoice INV-1', true],
      [30000, 'EUIPO filing by local counsel', true]
    ])
    // The bank's two lines each find their match.
    await db.transaction(tx => importBankFile(tx, checking, { fileName: 'c.csv', flip: false, preview: false, text: 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,11/10/2026,WIRE TO MULLER,-400.00,WIRE_OUTGOING,,\nDEBIT,11/10/2026,WIRE FEE,-40.00,FEE_TRANSACTION,,\n' }, userId))
    const lines = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })) as any[]
    for (const l of lines) {
      const exact = l.candidates.find((c: any) => c.exact)
      expect(exact).toBeTruthy()
      await db.transaction(tx => matchToBooks(tx, l.id, [exact.lineId]))
    }
    expect((await loadBill(db, b.id)).payments[0]).toMatchObject({ matched: true, feeCents: 4000 })
  })

  it('removing a payment takes its passed-on fee off the matter', async () => {
    const b = await enter([{ accountId: acct['6750']!, description: 'Search', amountCents: 5000, matterId: matter }], 'INV-2')
    const { payment } = await db.transaction(tx => payBill(tx, b.id, { paidOn: '2026-11-11', amountCents: 5000, bankAccountId: checking, reference: null, method: 'wire', feeCents: 2500 }, userId))
    expect(await db.select().from(expenses).where(eq(expenses.billPaymentId, payment.id))).toHaveLength(1)
    await db.transaction(tx => removeBillPayment(tx, payment.id, userId))
    expect(await db.select().from(expenses).where(eq(expenses.billPaymentId, payment.id))).toHaveLength(0)
    expect((await loadBill(db, b.id)).status).toBe('open')
  })

  it('a firm that does not pass fees on books the whole fee as its own', async () => {
    await putSetting(db, 'payment_fees', PaymentFees.parse({ passThrough: false }))
    const before = await balance('6050')
    const b = await enter([{ accountId: acct['6750']!, description: 'Courier', amountCents: 2000, matterId: matter }], 'INV-3')
    await db.transaction(tx => payBill(tx, b.id, { paidOn: '2026-11-12', amountCents: 2000, bankAccountId: checking, reference: null, method: 'wire', feeCents: 2500 }, userId))
    expect(await balance('6050')).toBe(before + 2500)
    await putSetting(db, 'payment_fees', PaymentFees.parse({}))
  })

  it('pays through BILL: nothing posts until BILL takes the money, then the bill is paid with BILL\'s fee', async () => {
    await saveBillCom(db, BillSettings.parse({ environment: 'production', username: 'aric@example.com', organizationId: '008abc', fundingAccountId: 'bac01', bankAccountId: checking }), { devKey: 'dk', password: 'pw' })
    let c = await loadBillCom(db)
    // In production BILL will not pay until this computer is trusted with a code.
    const b = await enter([{ accountId: acct['6750']!, description: 'Trademark watch', amountCents: 12000, matterId: matter }], 'W-9')
    const { api } = await billComSession(c)
    await createBillVendor(db, api, vendor, { name: 'Müller Patentanwälte', email: null, line1: 'Leopoldstr. 1', line2: null, city: 'München', state: null, zip: '80802', country: 'DE' })
    await expect(sendBillPayment(db, c, b.id, { method: 'ach', amountCents: 12000, processOn: '2099-01-02' }, userId)).rejects.toThrow(/code from your phone/)
    await finishTrust(db, c, 'ch1', '123456')
    c = await loadBillCom(db)
    expect(bill.logins.at(-1)).not.toHaveProperty('rememberMeId')

    await expect(sendBillPayment(db, c, b.id, { method: 'ach', amountCents: 12001, processOn: '2099-01-02' }, userId)).rejects.toThrow(/more than the balance/)
    const order = await sendBillPayment(db, c, b.id, { method: 'ach', amountCents: 12000, processOn: '2099-01-02' }, userId)
    expect(bill.logins.at(-1)).toMatchObject({ rememberMeId: 'remember-1' })
    expect(order).toMatchObject({ status: 'scheduled', method: 'ach', feeCents: 59, amountCents: 12000 })
    const [sent] = [...bill.payments.values()]
    expect(sent).toMatchObject({ amount: 120, fundingAccount: { type: 'BANK_ACCOUNT', id: 'bac01' } })
    expect([...bill.bills.values()][0]).toMatchObject({ invoice: { invoiceNumber: 'W-9', invoiceDate: '2026-11-01' }, billLineItems: [{ amount: 120, description: 'Trademark watch' }] })
    // The same balance cannot be sent twice.
    await expect(sendBillPayment(db, c, b.id, { method: 'ach', amountCents: 1, processOn: '2099-01-02' }, userId)).rejects.toThrow(/already sent to BILL/)

    const session = (await billComSession(c)).api
    let r = await syncVendorPayments(db, session, c.settings)
    expect(r.recorded).toHaveLength(0)
    expect((await loadBill(db, b.id)).paidCents).toBe(0)

    sent.singleStatus = 'PROCESSED'
    sent.processDate = '2026-11-20'
    r = await syncVendorPayments(db, session, c.settings)
    expect(r.recorded).toEqual([order.id])
    const after = await loadBill(db, b.id)
    expect(after).toMatchObject({ status: 'paid', paidCents: 12000 })
    expect(after.payments[0]).toMatchObject({ paidOn: '2026-11-20', method: 'ach', feeCents: 59, reference: `BILL ${sent.confirmationNumber}` })
    const [o] = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.id, order.id))
    expect(o).toMatchObject({ status: 'paid', providerStatus: 'PROCESSED' })
    expect(o!.billPaymentId).toBe(after.payments[0]!.id)
    // Checking again records nothing twice.
    expect((await syncVendorPayments(db, session, c.settings)).recorded).toHaveLength(0)

    // A bounce after it was recorded is flagged, not undone.
    sent.singleStatus = 'DISBURSEMENT_FAILED_VENDOR_BANK_REJECTED'
    r = await syncVendorPayments(db, session, c.settings)
    expect(r.problems[0]).toMatch(/still recorded/)
    expect((await loadBill(db, b.id)).status).toBe('paid')
  })

  it('a scheduled BILL payment can be cancelled, which frees the balance', async () => {
    const c = await loadBillCom(db)
    const b = await enter([{ accountId: acct['6100']!, description: 'Translation', amountCents: 8000, matterId: null }], 'T-1')
    const order = await sendBillPayment(db, c, b.id, { method: 'ach', amountCents: 8000, processOn: '2099-01-02' }, userId)
    expect((await cancelBillPayment(db, c, order.id)).status).toBe('canceled')
    const again = await sendBillPayment(db, c, b.id, { method: 'ach', amountCents: 8000, processOn: '2099-01-02' }, userId)
    expect(again.status).toBe('scheduled')
    expect((await db.select().from(bills).where(eq(bills.id, b.id)))[0]!.billExternalId).toBeTruthy()
  })

  it('a bill can go to BILL to be paid there, and paying it here later uses the same bill at BILL', async () => {
    const c = await loadBillCom(db)
    const b = await enter([{ accountId: acct['6100']!, description: 'Search report', amountCents: 4500, matterId: null }], 'S-7')
    const before = { bills: bill.bills.size, payments: bill.payments.size }
    const first = await sendBillToBill(db, c, b.id)
    expect(first.already).toBe(false)
    expect(bill.bills.size).toBe(before.bills + 1)
    expect(bill.payments.size).toBe(before.payments)
    expect(bill.bills.get(first.billExternalId)).toMatchObject({ invoice: { invoiceNumber: 'S-7' }, billLineItems: [{ amount: 45 }] })
    expect(await sendBillToBill(db, c, b.id)).toEqual({ billExternalId: first.billExternalId, already: true })
    expect((await loadBill(db, b.id)).paidCents).toBe(0)
    await sendBillPayment(db, c, b.id, { method: 'ach', amountCents: 4500, processOn: '2099-01-02' }, userId)
    expect(bill.bills.size).toBe(before.bills + 1)
    expect([...bill.payments.values()].at(-1)).toMatchObject({ billId: first.billExternalId })
  })

  it('voiding a bill here cancels its scheduled BILL payment and removes it at BILL', async () => {
    const c = await loadBillCom(db)
    const b = await enter([{ accountId: acct['6100']!, description: 'Courier', amountCents: 2500, matterId: null }], 'V-1')
    const order = await sendBillPayment(db, c, b.id, { method: 'ach', amountCents: 2500, processOn: '2099-01-02' }, userId)
    const externalId = (await db.select().from(bills).where(eq(bills.id, b.id)))[0]!.billExternalId!
    await expect(releaseFromBill(db, c, b.id, 'edit')).rejects.toThrow(/Cancel it under "Through BILL"/)
    expect(await releaseFromBill(db, c, b.id, 'void')).toEqual({ wasAtBill: true })
    expect(bill.payments.get(order.externalId).singleStatus).toBe('CANCELED')
    expect(bill.bills.get(externalId).archived).toBe(true)
    expect((await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.id, order.id)))[0]!.status).toBe('canceled')
    expect((await db.select().from(bills).where(eq(bills.id, b.id)))[0]!.billExternalId).toBeNull()
  })

  it('a bill changed here replaces its copy at BILL, and one deleted at BILL is added again', async () => {
    const c = await loadBillCom(db)
    const b = await enter([{ accountId: acct['6100']!, description: 'Docs', amountCents: 1000, matterId: null }], 'E-1')
    const { billExternalId: first } = await sendBillToBill(db, c, b.id)
    expect(await releaseFromBill(db, c, b.id, 'edit')).toEqual({ wasAtBill: true })
    expect(bill.bills.get(first).archived).toBe(true)
    await db.transaction(tx => saveBill(tx, b.id, BillInput.parse({ vendorId: vendor, billedOn: '2026-11-01', number: 'E-1', lines: [{ accountId: acct['6100']!, description: 'Docs', amountCents: 1500, matterId: null }] }), userId))
    const { billExternalId: second } = await sendBillToBill(db, c, b.id)
    expect(second).not.toBe(first)
    expect(bill.bills.get(second)).toMatchObject({ billLineItems: [{ amount: 15 }] })

    // Deleted at BILL: paying from here adds the bill again rather than failing.
    bill.bills.delete(second)
    await sendBillPayment(db, c, b.id, { method: 'ach', amountCents: 1500, processOn: '2099-01-02' }, userId)
    const third = (await db.select().from(bills).where(eq(bills.id, b.id)))[0]!.billExternalId!
    expect(third).not.toBe(second)
    expect([...bill.payments.values()].at(-1)).toMatchObject({ billId: third })
  })

  it('a payment scheduled in BILL itself shows as scheduled here, and is recorded only when BILL takes the money', async () => {
    const c = await loadBillCom(db)
    const b = await enter([{ accountId: acct['6100']!, description: 'Foreign associate', amountCents: 50000, matterId: null }], 'W-77')
    const { billExternalId } = await sendBillToBill(db, c, b.id)
    const { api } = await billComSession(c)
    // Only added to BILL: nothing to find.
    expect((await discoverBillPayments(db, api)).found).toHaveLength(0)

    const vendorId = [...bill.bills.values()].find(x => x.id === billExternalId)!.vendorId
    bill.payments.set('stpW1', { id: 'stpW1', vendorId, billPayments: [{ billId: billExternalId, amount: 500 }], amount: 500, disbursementType: 'WIRE', processDate: '2026-12-04', singleStatus: 'SCHEDULED', confirmationNumber: 'PW1' })
    // A cancelled one is ignored.
    bill.payments.set('stpW0', { id: 'stpW0', vendorId, billId: billExternalId, amount: 500, disbursementType: 'ACH', singleStatus: 'CANCELED' })
    const r = await discoverBillPayments(db, api)
    expect(r.found).toHaveLength(1)
    const [o] = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.externalId, 'stpW1'))
    expect(o).toMatchObject({ billId: b.id, status: 'scheduled', amountCents: 50000, method: 'intl_wire', feeCents: 1999, processOn: '2026-12-04', createdBy: null })
    expect((await discoverBillPayments(db, api)).found).toHaveLength(0)
    expect((await loadBill(db, b.id)).paidCents).toBe(0)

    await syncVendorPayments(db, api, c.settings)
    expect((await loadBill(db, b.id)).status).toBe('open')
    bill.payments.get('stpW1').singleStatus = 'PROCESSED'
    expect((await syncVendorPayments(db, api, c.settings)).recorded).toEqual([o!.id])
    expect(await loadBill(db, b.id)).toMatchObject({ status: 'paid', paidCents: 50000 })
  })

  it('a payment whose kind BILL names only later gets its fee then', async () => {
    const c = await loadBillCom(db)
    const b = await enter([{ accountId: acct['6100']!, description: 'Agent fee', amountCents: 25000, matterId: null }], 'K-1')
    const { billExternalId } = await sendBillToBill(db, c, b.id)
    const { api } = await billComSession(c)
    const vendorId = bill.bills.get(billExternalId).vendorId
    bill.payments.set('stpK1', { id: 'stpK1', vendorId, billId: billExternalId, amount: 250, processDate: '2026-12-03', singleStatus: 'SCHEDULED' })
    await discoverBillPayments(db, api)
    const pick = async () => (await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.externalId, 'stpK1')))[0]!
    expect(await pick()).toMatchObject({ method: 'other', feeCents: 0 })
    bill.payments.get('stpK1').disbursementType = 'INTERNATIONAL_WIRE'
    await syncVendorPayments(db, api, c.settings)
    expect(await pick()).toMatchObject({ method: 'intl_wire', feeCents: 1999, status: 'scheduled' })
  })

  it('one wire for several bills: each bill paid, the fee shared by amount, and the bank\'s two lines each match the group', async () => {
    const a = await enter([{ accountId: acct['1300']!, description: 'Opposition filing', amountCents: 30000, matterId: matter }], 'G-1')
    const b = await enter([{ accountId: acct['6100']!, description: 'Advice', amountCents: 15000, matterId: null }], 'G-2')
    const before = { advanced: await balance('1300'), fees: await balance('6050'), bank: await balance('1000') }
    const r = await db.transaction(tx => payBills(tx, { paidOn: '2026-11-20', bankAccountId: checking, reference: 'W-123', method: 'intl_wire', feeCents: 4500, bills: [{ billId: a.id, amountCents: 30000 }, { billId: b.id, amountCents: 15000 }] }, userId))
    expect(r.paymentGroup).toBeTruthy()
    expect(r.paid.map(p => [p.payment.feeCents, p.payment.paymentGroup])).toEqual([[3000, r.paymentGroup], [1500, r.paymentGroup]])
    expect((await loadBill(db, a.id)).status).toBe('paid')
    expect((await loadBill(db, b.id)).status).toBe('paid')
    // The matter's bill carries its 3000 share of the fee as a billable cost; the firm's bill's 1500 is the firm's.
    expect(await balance('1300') - before.advanced).toBe(33000)
    expect(await balance('6050') - before.fees).toBe(1500)
    expect(before.bank - await balance('1000')).toBe(49500)
    const loaded = await loadBill(db, a.id)
    expect(loaded.payments[0]).toMatchObject({ groupCents: 45000, together: [{ vendor: 'Müller Patentanwälte', number: 'G-2' }] })

    await db.transaction(tx => importBankFile(tx, checking, { fileName: 'g.csv', flip: false, preview: false, text: 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,11/20/2026,WIRE TO MULLER,-450.00,WIRE_OUTGOING,,\nDEBIT,11/20/2026,WIRE FEE,-45.00,FEE_TRANSACTION,,\n' }, userId))
    const lines = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })) as any[]
    expect(lines).toHaveLength(2)
    for (const l of lines) {
      const exact = l.candidates.find((c: any) => c.exact)
      expect(exact?.together).toHaveLength(2)
      await db.transaction(tx => matchToBooks(tx, l.id, exact.together))
    }
    expect((await loadBill(db, a.id)).payments[0]!.matched).toBe(true)
    expect((await loadBill(db, b.id)).payments[0]!.matched).toBe(true)
    for (const l of lines) await db.transaction(tx => undoTxn(tx, l.id, userId))
    await db.execute(sql`delete from bank_transactions where status = 'new'`)
  })

  it('pays several bills through BILL at once: combined into one payment, recorded together when BILL takes the money', async () => {
    const c = await loadBillCom(db)
    const [v] = await db.select().from(contacts).where(eq(contacts.id, vendor))
    bill.vendors.get(v!.billVendorId!).combinePayments = true
    const a = await enter([{ accountId: acct['6750']!, description: 'Renewal', amountCents: 21000, matterId: matter }], 'B-1')
    const b = await enter([{ accountId: acct['6100']!, description: 'Advice', amountCents: 11000, matterId: null }], 'B-2')
    await expect(sendBillPayments(db, c, { method: 'ach', processOn: '2099-01-02', bills: [{ billId: a.id, amountCents: 21001 }, { billId: b.id, amountCents: 11000 }] }, userId)).rejects.toThrow(/more than is left/)
    const orders = await sendBillPayments(db, c, { method: 'ach', processOn: '2099-01-02', bills: [{ billId: a.id, amountCents: 21000 }, { billId: b.id, amountCents: 11000 }] }, userId)
    expect(orders).toHaveLength(2)
    expect(new Set(orders.map(o => o.externalId)).size).toBe(1)
    expect(orders[0]!.paymentGroup).toBeTruthy()
    expect(orders[0]!.paymentGroup).toBe(orders[1]!.paymentGroup)
    // ACH is 0.59 for the one payment, shared by amount.
    expect(orders.map(o => o.feeCents).sort()).toEqual([20, 39])
    expect(bill.bulk.at(-1)).toMatchObject({ processDate: '2099-01-02', fundingAccount: { id: 'bac01', vendorId: v!.billVendorId }, payments: [{ amount: 210 }, { amount: 110 }] })
    // The same balance cannot go to BILL twice.
    await expect(sendBillPayment(db, c, a.id, { method: 'ach', amountCents: 1, processOn: '2099-01-02' }, userId)).rejects.toThrow(/already sent to BILL/)

    const { api } = await billComSession(c)
    bill.payments.get(orders[0]!.externalId).singleStatus = 'PROCESSED'
    bill.payments.get(orders[0]!.externalId).processDate = '2026-11-21'
    const r = await syncVendorPayments(db, api, c.settings)
    expect(r.recorded).toHaveLength(2)
    const pa = (await loadBill(db, a.id)).payments
    const pb = (await loadBill(db, b.id)).payments
    expect(pa[0]).toMatchObject({ amountCents: 21000, groupCents: 32000 })
    expect(pb[0]).toMatchObject({ amountCents: 11000, groupCents: 32000 })
    // BILL's one withdrawal finds both.
    await db.transaction(tx => importBankFile(tx, checking, { fileName: 'b.csv', flip: false, preview: false, text: 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,11/21/2026,BILL.COM PAYABLES,-320.00,ACH_DEBIT,,\n' }, userId))
    const [l] = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 50 })) as any[]
    expect(l.candidates.find((x: any) => x.exact)?.together).toHaveLength(2)
    await db.execute(sql`delete from bank_transactions where status = 'new'`)
  })

  it('without combining, BILL makes one payment per bill, and cancelling one leaves the other', async () => {
    const c = await loadBillCom(db)
    const [v] = await db.select().from(contacts).where(eq(contacts.id, vendor))
    bill.vendors.get(v!.billVendorId!).combinePayments = false
    const a = await enter([{ accountId: acct['6100']!, description: 'One', amountCents: 5000, matterId: null }], 'S-1')
    const b = await enter([{ accountId: acct['6100']!, description: 'Two', amountCents: 7000, matterId: null }], 'S-2')
    const orders = await sendBillPayments(db, c, { method: 'ach', processOn: '2099-01-02', bills: [{ billId: a.id, amountCents: 5000 }, { billId: b.id, amountCents: 7000 }] }, userId)
    expect(new Set(orders.map(o => o.externalId)).size).toBe(2)
    expect(orders.every(o => o.paymentGroup === null && o.feeCents === 59)).toBe(true)
    await cancelBillPayment(db, c, orders[0]!.id)
    const after = await db.select().from(vendorPaymentOrders).where(sql`${vendorPaymentOrders.id} in (${orders[0]!.id}, ${orders[1]!.id})`)
    expect(after.map(o => o.status).sort()).toEqual(['canceled', 'scheduled'])
    await cancelBillPayment(db, c, orders[1]!.id)
  })

  it('a combined payment made in BILL itself is found for each of its bills', async () => {
    const c = await loadBillCom(db)
    const a = await enter([{ accountId: acct['6100']!, description: 'X', amountCents: 3000, matterId: null }], 'D-1')
    const b = await enter([{ accountId: acct['6100']!, description: 'Y', amountCents: 4000, matterId: null }], 'D-2')
    const ea = (await sendBillToBill(db, c, a.id)).billExternalId
    const eb = (await sendBillToBill(db, c, b.id)).billExternalId
    const { api } = await billComSession(c)
    const vendorId = bill.bills.get(ea).vendorId
    bill.payments.set('stpD1', { id: 'stpD1', vendorId, amount: 70, billPayments: [{ billId: ea, amount: 30 }, { billId: eb, amount: 40 }], disbursementType: 'ACH', processDate: '2026-12-04', singleStatus: 'SCHEDULED' })
    const r = await discoverBillPayments(db, api)
    expect(r.found).toHaveLength(2)
    const found = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.externalId, 'stpD1'))
    expect(found.map(o => o.amountCents).sort()).toEqual([3000, 4000])
    expect(found[0]!.paymentGroup).toBe(found[1]!.paymentGroup)
    expect(found.reduce((n, o) => n + o.feeCents, 0)).toBe(59)
  })
})
