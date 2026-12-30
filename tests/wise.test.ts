/** Paying foreign vendors through Wise, against a stand-in Wise server. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bankRules, bankTransactions, bills, contacts, expenses, journalLines, ledgerAccounts, matterStatuses, matters, users, vendorPaymentOrders } from '../server/db/schema'
import { accountTotals } from '../server/utils/accounting'
import { changeBillTo, loadBill, payBill, saveBill } from '../server/utils/bills'
import { releaseFromBill, loadBillCom } from '../server/utils/billcom'
import {
  cancelWisePayment, ensureWiseBankAccount, findWiseRecipients, linkWiseRecipient, loadWise, saveWise, sendWisePayment, sendWiseTransfer,
  syncWisePayments, wiseApi, wiseBalances, wisePaths, wiseProfiles, wiseQuote, wiseRate, wiseSession
} from '../server/utils/wise'
import { BillInput } from '../shared/bills'
import { postManualEntry } from '../server/utils/accounting'
import { firmToday } from '../server/utils/ledger'
import { loadWiseFeed, readStatement, saveWiseFeed, statementPath, syncWiseFeed, wiseLinesIn } from '../server/utils/wiseFeed'
import { applyRules, categorize, listBankAccounts, listBankTransactions, matchToBooks, topUpFeeAllowedCents, undoTxn } from '../server/utils/bank'
import { WiseSettings, feeDescription, rescaleLines, wiseTransferState } from '../shared/vendorPayments'

describe('Wise helpers', () => {
  it('finds the USD balance when the dated path wraps the list or leaves USD out', async () => {
    const asked: string[] = []
    const fake = (answers: Record<string, unknown>) => (async (_m: string, path: string) => { asked.push(path); return answers[path] }) as any
    const dated = wisePaths('dated').balances('22')
    const legacy = wisePaths('legacy').balances('22')
    const wrapped = await wiseBalances(fake({ [dated]: { content: [{ id: 5, currency: 'usd', amount: { value: 12.5 } }] } }), wisePaths('dated'), '22')
    expect(wrapped).toEqual([{ id: '5', currency: 'USD', valueCents: 1250 }])
    asked.length = 0
    const fallback = await wiseBalances(fake({ [dated]: [{ id: 6, currency: 'EUR', amount: { value: 1 } }], [legacy]: [{ id: 7, currency: 'USD', amount: { value: 3 } }] }), wisePaths('dated'), '22')
    expect(asked).toEqual([dated, legacy])
    expect(fallback.find(b => b.currency === 'USD')?.id).toBe('7')
  })
  it('reads a Wise statement into bank lines, signed, on the firm\'s day', () => {
    const { lines, endCents } = readStatement({
      transactions: [
        { type: 'DEBIT', date: '2026-12-11T03:30:00Z', amount: { value: -1004.12, currency: 'USD' }, totalFees: { value: 4.12 }, details: { type: 'TRANSFER', description: 'Sent money to Chang Tsi & Partners' }, referenceNumber: 'TRANSFER-501' },
        { type: 'CREDIT', date: '2026-12-11T15:00:00Z', amount: { value: 2000, currency: 'USD' }, details: { type: 'DEPOSIT', senderName: 'JACOVER LAW LLC' }, referenceNumber: 'DEPOSIT-9' },
        { type: 'DEBIT', date: '2026-12-11T15:00:00Z', amount: { value: 0, currency: 'USD' }, details: {}, referenceNumber: 'X-0' }
      ],
      endOfStatementBalance: { value: 995.88, currency: 'USD' }
    })
    expect(lines).toEqual([
      { ref: 'TRANSFER-501', postedOn: '2026-12-10', description: 'Sent money to Chang Tsi & Partners', amountCents: -100412, kind: 'TRANSFER' },
      { ref: 'DEPOSIT-9', postedOn: '2026-12-11', description: 'DEPOSIT JACOVER LAW LLC', amountCents: 200000, kind: 'DEPOSIT' }
    ])
    expect(endCents).toBe(99588)
    expect(statementPath('dated', '22', '9002', '2026-12-01T00:00:00.000Z', '2026-12-11T00:00:00.000Z'))
      .toBe('/2026Q4/profiles/22/balance-statements/9002/statement.json?currency=USD&intervalStart=2026-12-01T00%3A00%3A00.000Z&intervalEnd=2026-12-11T00%3A00%3A00.000Z&type=COMPACT')
  })
  it('reads Wise\'s transfer statuses', () => {
    expect(wiseTransferState('incoming_payment_waiting')).toBe('waiting')
    expect(wiseTransferState('processing')).toBe('out')
    expect(wiseTransferState('funds_converted')).toBe('out')
    expect(wiseTransferState('outgoing_payment_sent')).toBe('out')
    expect(wiseTransferState('cancelled')).toBe('canceled')
    expect(wiseTransferState('bounced_back')).toBe('failed')
    expect(wiseTransferState('funds_refunded')).toBe('failed')
  })
  it('splits a new total across lines in proportion, cent for cent', () => {
    expect(rescaleLines([30000, 10000], 41000)).toEqual([30750, 10250])
    expect(rescaleLines([1, 1, 1], 100).reduce((n, a) => n + a, 0)).toBe(100)
    expect(rescaleLines([12345], 12001)).toEqual([12001])
  })
  it('names the fee a client sees', () => {
    expect(feeDescription('wise', 'Chang Tsi & Partners', 'HK-77')).toBe('Wise transfer fee, Chang Tsi & Partners invoice HK-77')
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

/** Just enough of Wise's API to quote, pay from a balance and report on a transfer. */
function standIn(opts: { dated: boolean }) {
  const prefix = opts.dated ? '/2026Q4' : ''
  const state = {
    balance: 5000, // USD
    recipients: [
      { id: 700, name: { fullName: 'Chang Tsi & Partners' }, currency: 'HKD', country: 'HK', longAccountSummary: 'HKD account ending in 4411', active: true },
      { id: 701, name: { fullName: 'Müller Patentanwälte' }, currency: 'USD', country: 'DE', longAccountSummary: 'USD account ending in 0042', active: true },
      { id: 702, name: { fullName: 'Old Vendor' }, currency: 'EUR', country: 'FR', active: false }
    ],
    quotes: new Map<string, any>(),
    transfers: new Map<string, any>(),
    funded: [] as any[],
    rejectNextFunding: null as string | null,
    tokens: [] as string[],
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
      state.tokens.push(String(req.headers.authorization))
      if (req.headers.authorization !== 'Bearer tok-good') return send(401, { error: 'invalid_token' })
      const full = req.url ?? ''
      if (full.startsWith('/v1/rates?')) {
        const q = new URL(`http://x${full}`).searchParams
        return send(200, [{ rate: q.get('source') === 'HKD' ? 0.1282 : 0.0066, source: q.get('source'), target: q.get('target'), time: '2026-12-21T12:00:00+0000' }])
      }
      if (prefix && !full.startsWith(`${prefix}/`)) return send(404, { errors: [{ code: 'NOT_FOUND', message: 'No such path' }] })
      const path = full.slice(prefix.length)
      const legacy = (v: string, p: string) => opts.dated ? p : `/${v}${p}`
      if (path === legacy('v2', '/profiles')) return send(200, [{ id: 11, type: 'PERSONAL', fullName: 'Aric Jacover' }, { id: 22, type: 'BUSINESS', businessName: 'Jacover Law LLC' }])
      if (path === legacy('v4', '/profiles/22/balances?types=STANDARD')) return send(200, [{ id: 9001, currency: 'EUR', amount: { value: 10, currency: 'EUR' } }, { id: 9002, currency: 'USD', amount: { value: state.balance, currency: 'USD' } }])
      if (path.startsWith(legacy('v2', '/accounts?'))) {
        const q = new URL(`http://x${path}`).searchParams
        const seek = Number(q.get('seekPosition') ?? 0)
        const page = state.recipients.slice(seek, seek + 2)
        return send(200, { content: page, seekPositionForNext: seek + 2 < state.recipients.length ? seek + 2 : null })
      }
      const one = path.match(/^(?:\/v2)?\/accounts\/(\d+)$/)
      if (one) {
        const r = state.recipients.find(x => String(x.id) === one[1])
        return r ? send(200, r) : send(404, { errors: [{ message: 'Recipient not found' }] })
      }
      const quoteNew = path === legacy('v3', '/profiles/22/quotes')
      if (quoteNew && req.method === 'POST') {
        const rate = body.targetCurrency === 'HKD' ? 7.8 : 1
        const target = body.targetAmount
        const source = Math.round(target / rate * 100) / 100
        const fee = body.targetCurrency === 'HKD' ? 4.12 : 1.5
        const q = {
          id: `q-${++state.n}`, rate, targetAccount: body.targetAccount, status: 'PENDING', rateExpirationTime: '2099-01-01T00:00:00Z',
          paymentOptions: [
            { payIn: 'BANK_TRANSFER', payOut: 'BANK_TRANSFER', fee: { total: fee + 1 }, sourceAmount: source + fee + 1, targetAmount: target, disabled: false },
            { payIn: 'BALANCE', payOut: 'BANK_TRANSFER', fee: { total: fee }, price: { total: { value: { amount: fee } } }, sourceAmount: Math.round((source + fee) * 100) / 100, targetAmount: target, disabled: false }
          ]
        }
        state.quotes.set(q.id, q)
        return send(200, q)
      }
      const quoteGet = path.match(/^(?:\/v3)?\/profiles\/22\/quotes\/([^/]+)$/)
      if (quoteGet) return state.quotes.has(quoteGet[1]!) ? send(200, state.quotes.get(quoteGet[1]!)) : send(404, { errors: [{ message: 'Quote not found' }] })
      if (path === legacy('v1', '/transfers') && req.method === 'POST') {
        const q = state.quotes.get(body.quoteUuid)
        const t = { id: 50000 + ++state.n, status: 'incoming_payment_waiting', rate: q.rate, targetAccount: body.targetAccount, quoteUuid: body.quoteUuid, details: body.details, targetValue: q.paymentOptions[1].targetAmount, customerTransactionId: body.customerTransactionId }
        state.transfers.set(String(t.id), t)
        return send(200, t)
      }
      const fund = path.match(/^(?:\/v3)?\/profiles\/22\/transfers\/(\d+)\/payments$/)
      if (fund) {
        const t = state.transfers.get(fund[1]!)
        state.funded.push({ transferId: fund[1], ...body })
        if (state.rejectNextFunding) {
          const code = state.rejectNextFunding
          state.rejectNextFunding = null
          return send(201, { type: 'BALANCE', status: 'REJECTED', errorCode: code })
        }
        t.status = 'processing'
        return send(201, { type: 'BALANCE', status: 'COMPLETED', balanceTransactionId: 1 })
      }
      const cancel = path.match(/^(?:\/v1)?\/transfers\/(\d+)\/cancel$/)
      if (cancel && req.method === 'PUT') {
        const t = state.transfers.get(cancel[1]!)
        t.status = 'cancelled'
        return send(200, t)
      }
      const tget = path.match(/^(?:\/v1)?\/transfers\/(\d+)$/)
      if (tget) return send(200, state.transfers.get(tget[1]!))
      send(404, { errors: [{ code: 'NOT_FOUND', message: `No stand-in for ${req.method} ${path}` }] })
    })
  })
  return { server, state }
}

suite('Wise payments', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let hk: string
  let de: string
  let matter: string
  let server: Server
  let wise: ReturnType<typeof standIn>['state']
  let wiseBank: string
  const acct: Record<string, string> = {}
  const balance = async (code: string) => (await accountTotals(db)).find(a => a.code === code)!.balanceCents
  const enter = (vendorId: string, lines: BillInput['lines'], number: string) =>
    db.transaction(tx => saveBill(tx, null, BillInput.parse({ vendorId, billedOn: '2026-11-01', number, lines }), userId)).then(r => r.bill)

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
    const people = await db.insert(contacts).values([
      { type: 'company', displayName: 'Chang Tsi & Partners', companyName: 'Chang Tsi & Partners' },
      { type: 'company', displayName: 'Müller Patentanwälte', companyName: 'Müller Patentanwälte' },
      { type: 'company', displayName: 'Halcyon Robotics, Inc.', companyName: 'Halcyon Robotics, Inc.' }
    ]).returning()
    hk = people[0]!.id
    de = people[1]!.id
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [m] = await db.insert(matters).values({ clientId: people[2]!.id, statusId: status!.id, openedOn: '2026-10-01', number: '0001', title: 'HK trademark', billingMode: 'hourly', hourlyRateCents: 40000 }).returning()
    matter = m!.id

    const s = standIn({ dated: true })
    server = s.server
    wise = s.state
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    process.env.JLPM_WISE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  afterAll(async () => {
    delete process.env.JLPM_WISE_URL
    server?.close()
    await db?.$client.end()
  })

  it('connecting finds the business profile and USD balance, and gives the balance its own account with a top-up rule', async () => {
    await expect(wiseProfiles(wiseApi('tok-bad', 'production'))).rejects.toThrow(/did not accept the API token/)
    const api = wiseApi('tok-good', 'production')
    const { style, profiles } = await wiseProfiles(api)
    expect(style).toBe('dated')
    expect(profiles.find(p => p.type === 'BUSINESS')).toEqual({ id: '22', type: 'BUSINESS', name: 'Jacover Law LLC' })
    const balances = await wiseBalances(api, wisePaths(style), '22')
    expect(balances.find(b => b.currency === 'USD')).toEqual({ id: '9002', currency: 'USD', valueCents: 500000 })

    wiseBank = await db.transaction(tx => ensureWiseBankAccount(tx))
    // A second time finds the same account.
    expect(await db.transaction(tx => ensureWiseBankAccount(tx))).toBe(wiseBank)
    const [bank] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, wiseBank))
    expect(bank).toMatchObject({ name: 'Wise USD balance', kind: 'checking' })
    const [ledger] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, bank!.ledgerAccountId))
    expect(ledger).toMatchObject({ code: '1010', type: 'asset' })
    const rules = await db.select().from(bankRules).where(eq(bankRules.accountId, ledger!.id))
    expect(rules).toHaveLength(1)
    expect(rules[0]).toMatchObject({ contains: 'WISE', direction: 'out' })

    await saveWise(db, WiseSettings.parse({ environment: 'production', profileId: '22', balanceId: '9002', bankAccountId: wiseBank }), { token: 'tok-good', style }, 'Jacover Law LLC')
    const c = await loadWise(db)
    expect(c.secrets).toEqual({ token: 'tok-good', style: 'dated' })
    expect(c.accountLabel).toBe('Jacover Law LLC')
  })

  it('finds recipients across pages, closest name first, leaving out inactive ones, and links a vendor', async () => {
    const c = await loadWise(db)
    const { api, paths } = wiseSession(c)
    const found = await findWiseRecipients(api, paths, '22', 'Chang Tsi')
    expect(found.map(r => r.name)).toEqual(['Chang Tsi & Partners', 'Müller Patentanwälte'])
    expect(found[0]).toMatchObject({ id: '700', currency: 'HKD', country: 'HK', summary: 'HKD account ending in 4411' })
    await linkWiseRecipient(db, api, paths, hk, '700')
    await linkWiseRecipient(db, api, paths, de, '701')
    expect((await db.select().from(contacts).where(eq(contacts.id, hk)))[0]!.wiseRecipientId).toBe('700')
  })

  it('pays an HKD invoice: the bill is changed to the dollars it cost, and the fee goes on the matter as its own line', async () => {
    const c = await loadWise(db)
    const { api, paths } = wiseSession(c)
    // Entered at an estimate of the dollars; the invoice is HK$7,800.
    const b = await enter(hk, [{ accountId: acct['1300']!, description: 'HK filing by local counsel', amountCents: 99000, matterId: matter }], 'HK-77')
    const recipient = (await findWiseRecipients(api, paths, '22', 'Chang'))[0]!
    const q = await wiseQuote(api, paths, '22', recipient, { targetAmount: 7800 })
    expect(q).toMatchObject({ amountCents: 100000, feeCents: 412, totalCents: 100412, targetCurrency: 'HKD', targetAmount: 7800, rate: 7.8 })

    await expect(sendWisePayment(db, c, b.id, { quoteId: q.id, matchBill: false }, userId)).rejects.toThrow(/more than the \$990.00 left/)
    expect(wise.transfers.size).toBe(0)

    const order = await sendWisePayment(db, c, b.id, { quoteId: q.id, matchBill: true }, userId)
    expect(order).toMatchObject({ provider: 'wise', status: 'paid', amountCents: 100000, feeCents: 412, method: 'wise', targetCurrency: 'HKD', providerStatus: 'processing' })
    expect(Number(order.targetAmount)).toBe(7800)
    expect(Number(order.rate)).toBe(7.8)
    expect(wise.funded).toEqual([{ transferId: order.externalId.replace('wise:', ''), type: 'BALANCE', balanceId: 9002 }])
    const sent = [...wise.transfers.values()][0]
    expect(sent.details.reference).toBe('Inv HK-77')

    const after = await loadBill(db, b.id)
    expect(after).toMatchObject({ status: 'paid', totalCents: 100000, paidCents: 100000 })
    expect(after.payments[0]).toMatchObject({ method: 'wise', feeCents: 412, from: 'Wise USD balance' })
    expect(after.payments[0]!.reference).toMatch(/^Wise \d+ \(7800.00 HKD\)$/)
    // The matter's cost follows the bill to the actual dollars, with Wise's fee beside it.
    const costs = await db.select().from(expenses).where(eq(expenses.matterId, matter))
    expect(costs.map(x => [x.amountCents, x.description]).sort()).toEqual([
      [100000, 'HK filing by local counsel'],
      [412, 'Wise transfer fee, Chang Tsi & Partners invoice HK-77']
    ])
    expect(await balance('1010')).toBe(-100412)
    expect(await balance('1300')).toBe(100412)
    expect(await balance('1000')).toBe(0)
  })

  it('pays a USD vendor the exact amount, leaving the bill as it is', async () => {
    const c = await loadWise(db)
    const { api, paths } = wiseSession(c)
    const b = await enter(de, [{ accountId: acct['6100']!, description: 'Opinion', amountCents: 25000, matterId: null }], 'M-1')
    const recipient = (await findWiseRecipients(api, paths, '22', 'Müller'))[0]!
    const q = await wiseQuote(api, paths, '22', recipient, { amountCents: 25000 })
    expect(q).toMatchObject({ amountCents: 25000, feeCents: 150, totalCents: 25150 })
    const order = await sendWisePayment(db, c, b.id, { quoteId: q.id, matchBill: true }, userId)
    expect(order.status).toBe('paid')
    expect((await loadBill(db, b.id))).toMatchObject({ status: 'paid', totalCents: 25000 })
    expect(await balance('6050')).toBe(150)
  })

  it('brings the Wise statement onto the Bank tab, matching payments made here and a top-up from Chase', async () => {
    const c = await loadWise(db)
    const today = firmToday()
    await saveWiseFeed(db, { startsOn: today })
    // A top-up from Chase, filed on the Chase side as a transfer into the Wise balance.
    const [wiseLedger] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, '1010'))
    await db.transaction(tx => postManualEntry(tx, { date: today, memo: 'Top up Wise', lines: [{ accountId: wiseLedger!.id, debitCents: 300000, creditCents: 0 }, { accountId: acct['1000']!, debitCents: 0, creditCents: 300000 }] }, userId))
    const orders = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.status, 'paid'))
    const hkOrder = orders.find(o => o.amountCents === 100000)!
    const deOrder = orders.find(o => o.amountCents === 25000)!
    const now = new Date().toISOString()
    const row = (type: string, value: number, ref: string, d: object) => ({ type, date: now, amount: { value, currency: 'USD' }, details: d, referenceNumber: ref })
    const statement = {
      transactions: [
        row('CREDIT', 3000, 'DEPOSIT-1', { type: 'DEPOSIT', senderName: 'JACOVER LAW LLC' }),
        row('DEBIT', -1004.12, `TRANSFER-${hkOrder.externalId.slice(5)}`, { type: 'TRANSFER', description: 'Sent money to Chang Tsi & Partners' }),
        row('DEBIT', -251.5, `TRANSFER-${deOrder.externalId.slice(5)}`, { type: 'TRANSFER', description: 'Sent money to Müller Patentanwälte' }),
        row('DEBIT', -12, 'CARD-77', { type: 'CARD', description: 'Card transaction of 12.00 USD issued by Some Shop' })
      ],
      endOfStatementBalance: { value: 1732.38, currency: 'USD' }
    }
    const asked: string[] = []
    const api = (async (_m: string, path: string) => { asked.push(path); return statement }) as any
    const r = await syncWiseFeed(db, c, api)
    expect(r).toMatchObject({ connected: true, added: 4, matched: 3, problems: [] })
    expect(asked[0]).toContain(`/2026Q4/profiles/22/balance-statements/9002/statement.json?currency=USD&intervalStart=${today}T00%3A00%3A00.000Z`)
    const lines = await wiseLinesIn(db, wiseBank)
    expect(lines.map(l => [l.fingerprint, l.status, l.amountCents]).sort()).toEqual([
      ['wise:CARD-77', 'new', -1200],
      ['wise:DEPOSIT-1', 'matched', 300000],
      [`wise:TRANSFER-${deOrder.externalId.slice(5)}`, 'matched', -25150],
      [`wise:TRANSFER-${hkOrder.externalId.slice(5)}`, 'matched', -100412]
    ].sort())
    const feed = await loadWiseFeed(db)
    expect(feed).toMatchObject({ startsOn: today, balanceCents: 173238, problem: null })
    // A second pass adds nothing.
    expect(await syncWiseFeed(db, c, api)).toMatchObject({ added: 0, matched: 0 })
    // A failure is kept to show, and does not throw.
    const broken = (async () => { throw Object.assign(new Error('Wise returned an error: boom'), { statusMessage: 'Wise returned an error: boom' }) }) as any
    expect((await syncWiseFeed(db, c, broken)).problems).toEqual(['Wise activity: Wise returned an error: boom'])
    expect((await loadWiseFeed(db)).problem).toMatch(/boom/)
    await syncWiseFeed(db, c, api)
  })

  it('asks Wise for nothing until the day the feed starts', async () => {
    const c = await loadWise(db)
    const before = await loadWiseFeed(db)
    await saveWiseFeed(db, { startsOn: '2999-01-01' })
    const never = (async () => { throw new Error('Wise was asked') }) as any
    expect(await syncWiseFeed(db, c, never)).toEqual({ connected: true, added: 0, matched: 0, problems: [] })
    await saveWiseFeed(db, before)
  })

  it('a top-up that arrives a little short is matched, and the difference booked as Wise\'s fee', async () => {
    const c = await loadWise(db)
    const today = firmToday()
    const [wiseLedger] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, '1010'))
    const topUp = (cents: number, memo: string) => db.transaction(tx => postManualEntry(tx, { date: today, memo, lines: [{ accountId: wiseLedger!.id, debitCents: cents, creditCents: 0 }, { accountId: acct['1000']!, debitCents: 0, creditCents: cents }] }, userId))
    await topUp(25100, 'Top up Wise 251')
    await topUp(50000, 'Top up Wise 500')
    const fees = await balance('6050')
    const wiseBefore = await balance('1010')
    const now = new Date().toISOString()
    const row = (value: number, ref: string) => ({ type: 'CREDIT', date: now, amount: { value, currency: 'USD' }, details: { type: 'DEPOSIT', senderName: 'JACOVER LAW LLC' }, referenceNumber: ref })
    // 250.57 for the 251.00 top-up; 480.00 is $20 short of the 500.00 one, too much to be a fee.
    const api = (async () => ({ transactions: [row(250.57, 'TRANSFER-251'), row(480, 'DEPOSIT-480')], endOfStatementBalance: { value: 0, currency: 'USD' } })) as any
    expect(await syncWiseFeed(db, c, api)).toMatchObject({ added: 2, matched: 1 })
    const lines = await wiseLinesIn(db, wiseBank)
    const short = lines.find(l => l.fingerprint === 'wise:TRANSFER-251')!
    expect(short.status).toBe('matched')
    expect(lines.find(l => l.fingerprint === 'wise:DEPOSIT-480')!.status).toBe('new')
    expect(await balance('6050')).toBe(fees + 43)
    expect(await balance('1010')).toBe(wiseBefore - 43)
    // Undo takes the fee back and frees the top-up.
    await db.transaction(tx => undoTxn(tx, short.id, userId))
    expect(await balance('6050')).toBe(fees)
    expect(await balance('1010')).toBe(wiseBefore)
    expect((await wiseLinesIn(db, wiseBank)).find(l => l.id === short.id)!.status).toBe('new')
    expect(topUpFeeAllowedCents(25100)).toBe(251)
    expect(topUpFeeAllowedCents(5000)).toBe(100)
    expect(topUpFeeAllowedCents(5_000_000)).toBe(1000)
  })

  it('a top-up entered from Chase after its Wise deposit came in is matched to it, fee and all', async () => {
    const c = await loadWise(db)
    const today = firmToday()
    const [wiseLedger] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, '1010'))
    const [chase] = (await listBankAccounts(db)).filter(a => a.kind === 'checking' && a.id !== wiseBank)
    const fees = await balance('6050')
    const wiseBefore = await balance('1010')
    const deposit = (value: number, ref: string) => ({ type: 'CREDIT', date: new Date().toISOString(), amount: { value, currency: 'USD' }, details: { type: 'DEPOSIT', senderName: 'JACOVER LAW LLC' }, referenceNumber: ref })
    const api = (async () => ({ transactions: [deposit(2000, 'TRANSFER-2572694873')], endOfStatementBalance: { value: 0, currency: 'USD' } })) as any
    expect(await syncWiseFeed(db, c, api)).toMatchObject({ added: 1, matched: 0 })
    const [sent] = await db.insert(bankTransactions).values({ bankAccountId: chase!.id, postedOn: today, description: 'WISE INC', amountCents: -200340, fingerprint: 'late-topup' }).returning()
    await db.transaction(tx => applyRules(tx, chase!.id))
    // The Chase line shows the split before anything is entered.
    const shown = (await listBankTransactions(db, { bankAccountId: chase!.id, status: 'new', limit: 100 })).find(l => l.id === sent!.id)!
    expect(shown).toMatchObject({ suggestedAccountId: wiseLedger!.id, topUp: { arrivedCents: 200000, feeCents: 340, feeAccountId: acct['6050'] } })
    const enterIt = () => db.transaction(tx => categorize(tx, sent!.id, { splits: [{ accountId: wiseLedger!.id, amountCents: 200340 }] }, userId))
    const entered = await enterIt()
    const line = async () => (await wiseLinesIn(db, wiseBank)).find(l => l.fingerprint === 'wise:TRANSFER-2572694873')!
    expect((await line()).status).toBe('matched')
    const posted = await db.select().from(journalLines).where(eq(journalLines.entryId, entered.journalEntryId!))
    expect(posted.map(l => [l.accountId, l.debitCents, l.creditCents]).sort()).toEqual([[wiseLedger!.id, 200000, 0], [acct['6050'], 340, 0], [chase!.ledgerAccountId, 0, 200340]].sort())
    // Counted once: only what reached Wise is in its balance.
    expect(await balance('1010')).toBe(wiseBefore + 200000)
    expect(await balance('6050')).toBe(fees + 340)

    // Undone on both sides, everything is back where it was, and entering it again works.
    await db.transaction(async tx => undoTxn(tx, (await line()).id, userId))
    await db.transaction(tx => undoTxn(tx, sent!.id, userId))
    expect(await balance('1010')).toBe(wiseBefore)
    expect(await balance('6050')).toBe(fees)
    await enterIt()
    expect((await line()).status).toBe('matched')
    expect(await balance('1010')).toBe(wiseBefore + 200000)

    // Split by hand, as the screen fills it in, it is matched the same way.
    await db.transaction(async tx => undoTxn(tx, (await line()).id, userId))
    await db.transaction(tx => undoTxn(tx, sent!.id, userId))
    await db.transaction(tx => categorize(tx, sent!.id, { splits: [{ accountId: wiseLedger!.id, amountCents: 200000 }, { accountId: acct['6050']!, amountCents: 340 }] }, userId))
    expect((await line()).status).toBe('matched')
    expect(await balance('1010')).toBe(wiseBefore + 200000)
    expect(await balance('6050')).toBe(fees + 340)
  })

  it('a larger top-up already in the books is offered on the Wise line, and matching it books the fee', async () => {
    const c = await loadWise(db)
    const today = firmToday()
    const [wiseLedger] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, '1010'))
    const fees = await balance('6050')
    const wiseBefore = await balance('1010')
    const api = (async () => ({ transactions: [{ type: 'CREDIT', date: new Date().toISOString(), amount: { value: 3000, currency: 'USD' }, details: { type: 'DEPOSIT' }, referenceNumber: 'TRANSFER-3000' }], endOfStatementBalance: { value: 0, currency: 'USD' } })) as any
    expect(await syncWiseFeed(db, c, api)).toMatchObject({ added: 1, matched: 0 })
    await db.transaction(tx => postManualEntry(tx, { date: today, memo: 'Top up by hand', lines: [{ accountId: wiseLedger!.id, debitCents: 300510, creditCents: 0 }, { accountId: acct['1000']!, debitCents: 0, creditCents: 300510 }] }, userId))
    const shown = (await listBankTransactions(db, { bankAccountId: wiseBank, status: 'new', limit: 100 })).find(l => l.fingerprint === 'wise:TRANSFER-3000')!
    const offered = shown.candidates.find(x => x.exact)!
    expect(offered).toMatchObject({ amountCents: 300510, feeCents: 510 })
    await db.transaction(tx => matchToBooks(tx, shown.id, [offered.lineId], userId))
    expect(await balance('1010')).toBe(wiseBefore + 300000)
    expect(await balance('6050')).toBe(fees + 510)
  })

  it('two Wise deposits that could each be the top-up are both left for review', async () => {
    const c = await loadWise(db)
    const today = firmToday()
    const [wiseLedger] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, '1010'))
    const [chase] = (await listBankAccounts(db)).filter(a => a.kind === 'checking' && a.id !== wiseBank)
    const deposit = (ref: string) => ({ type: 'CREDIT', date: new Date().toISOString(), amount: { value: 7000, currency: 'USD' }, details: { type: 'DEPOSIT' }, referenceNumber: ref })
    await syncWiseFeed(db, c, (async () => ({ transactions: [deposit('DEPOSIT-7A'), deposit('DEPOSIT-7B')], endOfStatementBalance: { value: 0, currency: 'USD' } })) as any)
    const [sent] = await db.insert(bankTransactions).values({ bankAccountId: chase!.id, postedOn: today, description: 'WISE INC', amountCents: -700500, fingerprint: 'twin-topup' }).returning()
    await db.transaction(tx => categorize(tx, sent!.id, { splits: [{ accountId: wiseLedger!.id, amountCents: 700500 }] }, userId))
    expect((await wiseLinesIn(db, wiseBank)).filter(l => l.amountCents === 700000).map(l => l.status)).toEqual(['new', 'new'])
  })

  it('a rejected funding (not enough in the balance) cancels the transfer and posts nothing', async () => {
    const c = await loadWise(db)
    const { api, paths } = wiseSession(c)
    const b = await enter(de, [{ accountId: acct['6100']!, description: 'Second opinion', amountCents: 10000, matterId: null }], 'M-2')
    const q = await wiseQuote(api, paths, '22', (await findWiseRecipients(api, paths, '22', 'Müller'))[0]!, { amountCents: 10000 })
    wise.rejectNextFunding = 'balance.insufficient-funds'
    await expect(sendWisePayment(db, c, b.id, { quoteId: q.id, matchBill: false }, userId)).rejects.toThrow(/not enough in the Wise USD balance/)
    const [o] = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.billId, b.id))
    expect(o).toMatchObject({ status: 'canceled', providerStatus: 'cancelled' })
    expect([...wise.transfers.values()].at(-1).status).toBe('cancelled')
    expect((await loadBill(db, b.id))).toMatchObject({ status: 'open', paidCents: 0 })
  })

  it('a transfer whose funding answer was lost is recorded by the next check, and a later bounce is flagged', async () => {
    const c = await loadWise(db)
    const { api, paths } = wiseSession(c)
    const b = await enter(de, [{ accountId: acct['6100']!, description: 'Third opinion', amountCents: 7000, matterId: null }], 'M-3')
    const q = await wiseQuote(api, paths, '22', (await findWiseRecipients(api, paths, '22', 'Müller'))[0]!, { amountCents: 7000 })
    // Funding fails on the way back: the order waits, nothing posted.
    const flaky: typeof api = async (method, path, body) => {
      if (path.includes('/payments')) {
        await api(method, path, body)
        throw Object.assign(new Error('Wise could not be reached.'), { statusMessage: 'Wise could not be reached.' })
      }
      return api(method, path, body)
    }
    await expect(sendWisePayment(db, c, b.id, { quoteId: q.id, matchBill: false }, userId, { api: flaky, paths })).rejects.toThrow(/could not be reached/)
    let [o] = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.billId, b.id))
    expect(o).toMatchObject({ status: 'scheduled' })
    expect(o!.problem).toMatch(/next check/)
    expect((await loadBill(db, b.id)).paidCents).toBe(0)
    // A change to the bill waits for it.
    await expect(releaseFromBill(db, await loadBillCom(db), b.id, 'edit')).rejects.toThrow(/Wise transfer for this bill has not finished/)

    let r = await syncWisePayments(db, c)
    expect(r.recorded).toEqual([o!.id])
    expect((await loadBill(db, b.id))).toMatchObject({ status: 'paid', paidCents: 7000 })
    ;[o] = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.billId, b.id))
    expect(o).toMatchObject({ status: 'paid', problem: null })
    expect((await syncWisePayments(db, c)).recorded).toHaveLength(0)

    // Sent to the vendor, it is still watched for a bounce.
    for (const other of wise.transfers.values()) if (other.status === 'processing') other.status = 'outgoing_payment_sent'
    const watched = (await syncWisePayments(db, c)).checked
    expect(watched).toBeGreaterThan(0)
    const t = wise.transfers.get(o!.externalId.replace('wise:', ''))
    t.status = 'bounced_back'
    r = await syncWisePayments(db, c)
    expect(r.problems[0]).toMatch(/bounced back/)
    expect((await loadBill(db, b.id)).status).toBe('paid')
    // Once flagged it is no longer asked about.
    expect((await syncWisePayments(db, c)).checked).toBe(watched - 1)
  })

  it('a transfer never paid for can be cancelled, and a stale or foreign quote is refused', async () => {
    const c = await loadWise(db)
    const { api, paths } = wiseSession(c)
    const b = await enter(de, [{ accountId: acct['6100']!, description: 'Fourth opinion', amountCents: 3000, matterId: null }], 'M-4')
    await expect(sendWisePayment(db, c, b.id, { quoteId: 'q-nope', matchBill: false }, userId)).rejects.toThrow(/Quote not found/)
    const hkQuote = await wiseQuote(api, paths, '22', (await findWiseRecipients(api, paths, '22', 'Chang'))[0]!, { targetAmount: 100 })
    await expect(sendWisePayment(db, c, b.id, { quoteId: hkQuote.id, matchBill: false }, userId)).rejects.toThrow(/different recipient/)

    const q = await wiseQuote(api, paths, '22', (await findWiseRecipients(api, paths, '22', 'Müller'))[0]!, { amountCents: 3000 })
    const lost: typeof api = async (method, path, body) => {
      if (path.includes('/payments')) throw Object.assign(new Error('timeout'), { statusMessage: 'timeout' })
      return api(method, path, body)
    }
    await expect(sendWisePayment(db, c, b.id, { quoteId: q.id, matchBill: false }, userId, { api: lost, paths })).rejects.toThrow(/timeout/)
    const [o] = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.billId, b.id))
    expect((await cancelWisePayment(db, c, o!.id)).status).toBe('canceled')
    expect(wise.transfers.get(o!.externalId.replace('wise:', '')).status).toBe('cancelled')
    expect((await loadBill(db, b.id))).toMatchObject({ status: 'open', paidCents: 0 })
    expect((await db.select().from(bills).where(eq(bills.id, b.id)))[0]!.status).toBe('open')
  })

  it('pays two HKD invoices with one transfer: each changed to its share of the dollars and the fee, and the one statement line matches both', async () => {
    const c = await loadWise(db)
    const { api, paths } = wiseSession(c)
    const a = await enter(hk, [{ accountId: acct['1300']!, description: 'Office action response', amountCents: 40000, matterId: matter }], 'HK-1')
    const b = await enter(hk, [{ accountId: acct['6100']!, description: 'Search', amountCents: 50000, matterId: null }], 'HK-2')
    const recipient = (await findWiseRecipients(api, paths, '22', 'Chang'))[0]!
    const q = await wiseQuote(api, paths, '22', recipient, { targetAmount: 7800 })
    await expect(sendWiseTransfer(db, c, [a.id, b.id], { quoteId: q.id, matchBill: false }, userId)).rejects.toThrow(/\$900.00 is owed/)
    const other = await enter(de, [{ accountId: acct['6100']!, description: 'X', amountCents: 100, matterId: null }], 'M-9')
    await expect(sendWiseTransfer(db, c, [a.id, other.id], { quoteId: q.id, matchBill: true }, userId)).rejects.toThrow(/one vendor/)

    const orders = await sendWiseTransfer(db, c, [a.id, b.id], { quoteId: q.id, matchBill: true }, userId)
    expect(orders).toHaveLength(2)
    expect(new Set(orders.map(o => o.externalId)).size).toBe(1)
    expect(orders.every(o => o.status === 'paid' && o.paymentGroup && o.paymentGroup === orders[0]!.paymentGroup)).toBe(true)
    // $1,000 split 4:5, and Wise's $4.12 fee with it.
    expect(orders.map(o => [o.amountCents, o.feeCents, Number(o.targetAmount)]).sort()).toEqual([[44444, 183, 3466.63], [55556, 229, 4333.37]])
    expect([...wise.transfers.values()].at(-1).details.reference).toBe('Inv HK-1 HK-2')
    expect(await loadBill(db, a.id)).toMatchObject({ status: 'paid', totalCents: 44444 })
    expect(await loadBill(db, b.id)).toMatchObject({ status: 'paid', totalCents: 55556 })
    expect((await loadBill(db, a.id)).payments[0]).toMatchObject({ groupCents: 100000, together: [{ number: 'HK-2' }] })

    const ref = `TRANSFER-${orders[0]!.externalId.slice(5)}`
    const statement = { transactions: [{ type: 'DEBIT', date: new Date().toISOString(), amount: { value: -1004.12, currency: 'USD' }, details: { type: 'TRANSFER', description: 'Sent money to Chang Tsi & Partners' }, referenceNumber: ref }], endOfStatementBalance: { value: 0, currency: 'USD' } }
    const r = await syncWiseFeed(db, c, (async () => statement) as any)
    expect(r).toMatchObject({ added: 1, matched: 1 })
    expect((await wiseLinesIn(db, wiseBank)).find(l => l.fingerprint === `wise:${ref}`)!.status).toBe('matched')
  })

  describe('invoices entered in their own currency', () => {
    const enterIn = (vendorId: string, currency: string, rate: number, lines: { accountId: string, description: string, foreignAmount: number, matterId: string | null }[], number: string) =>
      db.transaction(tx => saveBill(tx, null, BillInput.parse({ vendorId, billedOn: '2026-12-01', number, currency, rate, lines: lines.map(l => ({ ...l, amountCents: 1 })) }), userId)).then(r => r.bill)

    it('estimates the dollars from Wise\'s rate', async () => {
      const { api } = wiseSession(await loadWise(db))
      expect(await wiseRate(api, 'hkd')).toEqual({ rate: 0.1282, at: '2026-12-21T12:00:00+0000' })
      expect(await wiseRate(api, 'USD')).toEqual({ rate: 1, at: null })
    })

    it('keeps the HKD amounts and works out the dollars from the rate, ignoring dollars sent from the screen', async () => {
      const b = await enterIn(hk, 'HKD', 0.128, [
        { accountId: acct['1300']!, description: 'Filing', foreignAmount: 5000, matterId: matter },
        { accountId: acct['6100']!, description: 'Search', foreignAmount: 2800, matterId: null }
      ], 'HK-500')
      expect(b).toMatchObject({ currency: 'HKD', foreignTotal: '7800.00', totalCents: 99840 })
      const loaded = await loadBill(db, b.id)
      expect(loaded.lines.map(l => [l.amountCents, Number(l.foreignAmount)])).toEqual([[64000, 5000], [35840, 2800]])
      expect(BillInput.safeParse({ vendorId: hk, billedOn: '2026-12-01', currency: 'HKD', lines: [{ accountId: acct['6100']!, amountCents: 1, foreignAmount: 10 }] }).success).toBe(false)
      expect(BillInput.safeParse({ vendorId: hk, billedOn: '2026-12-01', currency: 'HKD', rate: 0.13, lines: [{ accountId: acct['6100']!, amountCents: 1 }] }).success).toBe(false)
      await db.transaction(tx => changeBillTo(tx, b.id, 99840, userId))
    })

    it('paying the whole HKD amount with Wise sets the dollars to what it cost, without being asked, keeping the HKD', async () => {
      const c = await loadWise(db)
      const { api, paths } = wiseSession(c)
      const b = await enterIn(hk, 'HKD', 0.128, [{ accountId: acct['1300']!, description: 'Renewal by local counsel', foreignAmount: 7800, matterId: matter }], 'HK-600')
      expect(b.totalCents).toBe(99840)
      const recipient = (await findWiseRecipients(api, paths, '22', 'Chang'))[0]!
      const q = await wiseQuote(api, paths, '22', recipient, { targetAmount: 7800 })
      const order = await sendWisePayment(db, c, b.id, { quoteId: q.id, matchBill: false }, userId)
      expect(order).toMatchObject({ status: 'paid', amountCents: 100000, targetCurrency: 'HKD' })
      const after = await loadBill(db, b.id)
      expect(after).toMatchObject({ status: 'paid', currency: 'HKD', foreignTotal: '7800.00', totalCents: 100000, paidCents: 100000 })
      expect(Number(after.rate)).toBeCloseTo(100000 / 100 / 7800, 8)
      expect(Number(after.lines[0]!.foreignAmount)).toBe(7800)
      const [cost] = await db.select().from(expenses).where(eq(expenses.id, after.lines[0]!.expenseId!))
      expect(cost!.amountCents).toBe(100000)
    })

    it('refuses to pay a JPY invoice to a recipient paid in another currency', async () => {
      const c = await loadWise(db)
      const { api, paths } = wiseSession(c)
      const b = await enterIn(hk, 'JPY', 0.0066, [{ accountId: acct['6100']!, description: 'Wrong vendor account', foreignAmount: 83600, matterId: null }], 'JP-1')
      const recipient = (await findWiseRecipients(api, paths, '22', 'Chang'))[0]!
      const q = await wiseQuote(api, paths, '22', recipient, { targetAmount: 100 })
      const before = wise.transfers.size
      await expect(sendWisePayment(db, c, b.id, { quoteId: q.id, matchBill: true }, userId)).rejects.toThrow(/in JPY, but Chang Tsi & Partners's recipient at Wise is paid in HKD/)
      expect(wise.transfers.size).toBe(before)
    })

    it('two HKD invoices paid together are split by their HKD amounts, so both come to the same rate', async () => {
      const c = await loadWise(db)
      const { api, paths } = wiseSession(c)
      const a = await enterIn(hk, 'HKD', 0.13, [{ accountId: acct['6100']!, description: 'A', foreignAmount: 3900, matterId: null }], 'HK-701')
      const b = await enterIn(hk, 'HKD', 0.12, [{ accountId: acct['6100']!, description: 'B', foreignAmount: 3900, matterId: null }], 'HK-702')
      const recipient = (await findWiseRecipients(api, paths, '22', 'Chang'))[0]!
      const q = await wiseQuote(api, paths, '22', recipient, { targetAmount: 7800 })
      const orders = await sendWiseTransfer(db, c, [a.id, b.id], { quoteId: q.id, matchBill: false }, userId)
      expect(orders.map(o => o.amountCents).sort()).toEqual([50000, 50000])
      expect((await loadBill(db, a.id)).totalCents).toBe(50000)
      expect((await loadBill(db, b.id)).totalCents).toBe(50000)
    })

    it('a dollar payment made elsewhere that pays it in full changes it to the dollars paid; a second one cannot', async () => {
      const b = await enterIn(hk, 'HKD', 0.128, [{ accountId: acct['1300']!, description: 'Wired from Chase', foreignAmount: 7800, matterId: matter }], 'HK-800')
      const chase = (await db.select().from(bankAccounts).where(eq(bankAccounts.name, 'Wise USD balance')))[0]!
      await db.transaction(tx => payBill(tx, b.id, { paidOn: '2026-12-02', amountCents: 101525, bankAccountId: chase.id, reference: null, settle: true }, userId))
      const after = await loadBill(db, b.id)
      expect(after).toMatchObject({ status: 'paid', totalCents: 101525, paidCents: 101525, foreignTotal: '7800.00' })
      expect(Number(after.rate)).toBeCloseTo(1015.25 / 7800, 8)
      await expect(db.transaction(tx => payBill(tx, b.id, { paidOn: '2026-12-02', amountCents: 100, bankAccountId: chase.id, reference: null, settle: true }, userId))).rejects.toThrow(/already/)
      const usd = await enter(de, [{ accountId: acct['6100']!, description: 'X', amountCents: 500, matterId: null }], 'M-50')
      await expect(db.transaction(tx => payBill(tx, usd.id, { paidOn: '2026-12-02', amountCents: 600, bankAccountId: chase.id, reference: null, settle: true }, userId))).rejects.toThrow(/Only an expense in another currency/)
    })
  })
})

suite('Wise on its older paths', () => {
  let server: Server
  beforeAll(async () => {
    server = standIn({ dated: false }).server
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    process.env.JLPM_WISE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  afterAll(() => {
    delete process.env.JLPM_WISE_URL
    server?.close()
  })
  it('falls back to /v1-/v4 paths when Wise does not know the dated ones', async () => {
    const api = wiseApi('tok-good', 'production')
    const { style, profiles } = await wiseProfiles(api)
    expect(style).toBe('legacy')
    expect(profiles).toHaveLength(2)
    expect((await wiseBalances(api, wisePaths(style), '22')).map(b => b.currency)).toEqual(['EUR', 'USD'])
  })
})
