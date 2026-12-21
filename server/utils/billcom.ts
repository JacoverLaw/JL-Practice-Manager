import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { billLines, bills, contacts, integrations, vendorPaymentOrders } from '../db/schema'
import { randomUUID } from 'node:crypto'
import { BillSettings, billPaymentState, feeFor, type BillPayInput, type BillPayManyInput, type PayMethod } from '#shared/vendorPayments'
import { splitByWeight } from '#shared/bills'
import { decryptSecret, encryptSecret } from './crypto'
import { getSetting, putSetting, deleteSetting } from './settings'
import { firmToday, ledgerFail } from './ledger'
import { loadPaymentFees, payBill } from './bills'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const fail = ledgerFail

/**
 * BILL (bill.com) pays vendor bills for the firm from the operating account.
 * The app sends it the vendor and the bill, asks it to pay, and then asks it
 * every few minutes how each payment stands. The Mini is not reachable from
 * the internet, so it asks rather than waits for BILL's webhooks.
 */

export const BILL_URLS = {
  production: 'https://gateway.prod.bill.com/connect',
  sandbox: 'https://gateway.stage.bill.com/connect'
} as const

/** What this computer is called at BILL when it is trusted for 30 days. */
const DEVICE = 'JL Practice Manager'

interface Secrets { devKey: string, password: string, rememberMeId?: string | null, rememberMeUntil?: string | null }

// ── Settings and keys ──────────────────────────────────────────────────────

export async function loadBillCom(db: Db | Tx) {
  const parsed = BillSettings.safeParse(await getSetting(db, 'billcom') ?? {})
  const settings = parsed.success ? parsed.data : BillSettings.parse({})
  const [row] = await db.select().from(integrations).where(eq(integrations.key, 'billcom')).limit(1)
  const secrets = row?.secretsEnc ? JSON.parse(decryptSecret(row.secretsEnc)) as Secrets : null
  return { settings, secrets, accountLabel: row?.accountLabel ?? null, connectedAt: row?.connectedAt ?? null }
}
export type BillConnection = Awaited<ReturnType<typeof loadBillCom>>

export async function saveBillCom(db: Db | Tx, settings: BillSettings, secrets: Secrets | null, label?: string | null) {
  await putSetting(db, 'billcom', settings)
  const values: Partial<typeof integrations.$inferInsert> = { updatedAt: new Date() }
  if (secrets) Object.assign(values, { secretsEnc: encryptSecret(JSON.stringify(secrets)), connectedAt: new Date() })
  if (label !== undefined) values.accountLabel = label
  await db.insert(integrations).values({ key: 'billcom', ...values }).onConflictDoUpdate({ target: integrations.key, set: values })
}

async function saveSecrets(db: Db | Tx, secrets: Secrets) {
  await db.update(integrations).set({ secretsEnc: encryptSecret(JSON.stringify(secrets)), updatedAt: new Date() }).where(eq(integrations.key, 'billcom'))
}

export async function forgetBillCom(db: Db | Tx) {
  await db.delete(integrations).where(eq(integrations.key, 'billcom'))
  await deleteSetting(db, 'billcom')
}

/** Ready to pay: signed in, with BILL's bank account and ours chosen. */
export const billComReady = (c: BillConnection) => !!c.secrets && !!c.settings.fundingAccountId && !!c.settings.bankAccountId

/** Trusted for payments until this date, when a code was entered in the last 30 days. */
export const trustedUntil = (c: BillConnection) => c.secrets?.rememberMeId && c.secrets.rememberMeUntil && c.secrets.rememberMeUntil > new Date().toISOString() ? c.secrets.rememberMeUntil : null

// ── Calling BILL ───────────────────────────────────────────────────────────

/** One call to BILL's v3 API, signed in. Tests pass a stand-in. */
export type BillApi = <T = any>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) => Promise<T>

interface BillError { code?: string, message?: string }

function explain(status: number, errors: BillError[] | null) {
  const e = errors?.[0]
  const code = e?.code ?? ''
  const said = String(e?.message ?? '').slice(0, 200)
  if (code === 'BDC_1101' || code === 'BDC_1102' || status === 401) return fail(409, `BILL did not accept the sign-in${said ? ` ("${said}"${code ? `, ${code}` : ''})` : code ? ` (${code})` : ''}. Check the developer key, email, password and organization ID, and that Environment matches where the key was made: a key from your regular BILL account needs Production; Sandbox needs a separate BILL sandbox account.`)
  if (code === 'BDC_1361') return fail(409, 'BILL needs a code from your phone before it will pay. Use "Trust this computer" under Settings, Integrations.')
  if (code === 'BDC_1144' || code === 'BDC_1322' || status === 429) return fail(503, 'BILL asked us to slow down. Try again in a minute.')
  if (code === 'BDC_1402') return fail(400, 'BILL is still verifying this vendor\'s bank account. Choose a date two business days from today.')
  if (code === 'BDC_1151' || code === 'BDC_1150') return fail(409, 'BILL says the bank account it pays from is not verified or set up. Finish that in BILL first.')
  if (code === 'BDC_1155') return fail(409, 'BILL does not pay vendors in that country.')
  return fail(status >= 500 ? 502 : 400, `BILL returned an error: ${said || `status ${status}`}${code ? ` (${code})` : ''}`)
}

async function call(base: string, method: string, path: string, headers: Record<string, string>, body?: unknown) {
  let res: Response
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'accept': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000)
    })
  }
  catch {
    throw fail(502, 'BILL could not be reached. Check the internet connection and try again.')
  }
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  }
  catch { /* not JSON */ }
  if (!res.ok) throw Object.assign(explain(res.status, Array.isArray(data) ? data : data ? [data] : null), { billCode: Array.isArray(data) ? data[0]?.code : data?.code, billStatus: res.status })
  return data
}

/**
 * Signs in to BILL and returns a caller for that session. With `trusted`, the
 * 30-day trust from a phone code is used, which BILL needs before it pays.
 * A session that has lapsed is signed in again once.
 */
export async function billComSession(c: BillConnection, opts: { trusted?: boolean } = {}): Promise<{ api: BillApi, trusted: boolean, organizationId: string }> {
  if (!c.secrets) throw fail(409, 'BILL is not connected. Add it under Settings, Integrations.')
  // JLPM_BILL_URL points at a stand-in when trying the app out; never set on the Mini.
  const base = process.env.JLPM_BILL_URL || BILL_URLS[c.settings.environment]
  const secrets = c.secrets
  const remember = opts.trusted && trustedUntil(c) ? { rememberMeId: secrets.rememberMeId, device: DEVICE } : {}
  const login = async () => await call(base, 'POST', '/v3/login', {}, {
    devKey: secrets.devKey, username: c.settings.username, password: secrets.password, organizationId: c.settings.organizationId, ...remember
  }) as { sessionId: string, organizationId: string, userId: string, trusted?: boolean }
  let session = await login()
  const api: BillApi = async (method, path, body) => {
    try {
      return await call(base, method, path, { devKey: secrets.devKey, sessionId: session.sessionId }, body)
    }
    catch (e: any) {
      if (e?.billCode !== 'BDC_1109') throw e
      session = await login()
      return await call(base, method, path, { devKey: secrets.devKey, sessionId: session.sessionId }, body)
    }
  }
  return { api, trusted: !!session.trusted, organizationId: session.organizationId }
}

const dollars = (cents: number) => Math.round(cents) / 100
const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100)

// ── Connection and trust ───────────────────────────────────────────────────

export interface BillFundingAccount { id: string, name: string, lastFour: string | null, status: string }

/** BILL's bank accounts the firm can pay from. */
export async function billFundingAccounts(api: BillApi): Promise<BillFundingAccount[]> {
  const data = await api<{ results?: any[] }>('GET', '/v3/funding-accounts/banks?max=100')
  return (data?.results ?? []).filter(b => !b.archived).map(b => ({
    id: String(b.id),
    name: [b.bankName, b.nameOnAccount].filter(Boolean).join(', ') || 'Bank account',
    lastFour: b.accountNumber ? String(b.accountNumber).slice(-4) : null,
    status: String(b.status ?? 'UNDEFINED')
  }))
}

/** Asks BILL to text a six-digit code to the phone on the BILL account. */
export async function startTrust(c: BillConnection) {
  const { api } = await billComSession(c)
  const r = await api<{ challengeId: string }>('POST', '/v3/mfa/challenge', { useBackup: false })
  if (!r?.challengeId) throw fail(502, 'BILL did not send a code.')
  return r.challengeId
}

/** Checks the code and keeps BILL's 30-day trust for this computer, encrypted. */
export async function finishTrust(db: Db | Tx, c: BillConnection, challengeId: string, token: string) {
  const { api } = await billComSession(c)
  const r = await api<{ rememberMeId: string }>('POST', '/v3/mfa/challenge/validate', { challengeId, token, rememberMe: true, device: DEVICE, machineName: DEVICE })
  if (!r?.rememberMeId) throw fail(400, 'BILL did not accept that code. Ask for a new one and try again.')
  // BILL keeps the trust for 30 days; a day less here asks again before it lapses.
  const until = new Date(Date.now() + 29 * 86_400_000).toISOString()
  await saveSecrets(db, { ...c.secrets!, rememberMeId: r.rememberMeId, rememberMeUntil: until })
  return until
}

// ── Vendors ────────────────────────────────────────────────────────────────

export interface BillVendor { id: string, name: string, email: string | null, currency: string, country: string | null, bankAccountStatus: string | null, payBy: string | null }

const toVendor = (v: any): BillVendor => ({
  id: String(v.id),
  name: String(v.name ?? ''),
  email: v.email ?? null,
  currency: String(v.billCurrency || 'USD'),
  country: v.address?.country ?? null,
  bankAccountStatus: v.bankAccountStatus ?? null,
  payBy: v.paymentInformation?.payByType ?? null
})

export async function findBillVendors(api: BillApi, name: string) {
  const q = name.trim() ? `&filters=${encodeURIComponent(`name:sw:"${name.trim().replace(/"/g, '')}"`)}` : ''
  const data = await api<{ results?: any[] }>('GET', `/v3/vendors?max=50${q}`)
  return (data?.results ?? []).filter(v => !v.archived).map(toVendor)
}

export async function getBillVendor(api: BillApi, id: string) {
  return toVendor(await api('GET', `/v3/vendors/${encodeURIComponent(id)}`))
}

export interface NewBillVendor { name: string, email: string | null, line1: string, line2: string | null, city: string, state: string | null, zip: string | null, country: string }

/** Adds the vendor at BILL and links our contact to it. Bank details are added at BILL, never here. */
export async function createBillVendor(db: Db | Tx, api: BillApi, contactId: string, v: NewBillVendor) {
  const made = await api<any>('POST', '/v3/vendors', {
    name: v.name.slice(0, 100),
    accountType: 'BUSINESS',
    email: v.email || undefined,
    address: { line1: v.line1, line2: v.line2 || undefined, city: v.city, stateOrProvince: v.state || undefined, zipOrPostalCode: v.zip || undefined, country: v.country },
    paymentInformation: { payeeName: v.name.slice(0, 100) }
  })
  await db.update(contacts).set({ billVendorId: String(made.id), updatedAt: new Date() }).where(eq(contacts.id, contactId))
  return toVendor(made)
}

export async function linkBillVendor(db: Db | Tx, api: BillApi, contactId: string, billVendorId: string) {
  const vendor = await getBillVendor(api, billVendorId)
  await db.update(contacts).set({ billVendorId: vendor.id, updatedAt: new Date() }).where(eq(contacts.id, contactId))
  return vendor
}

// ── Paying ─────────────────────────────────────────────────────────────────

const METHOD_OF: Record<string, PayMethod> = { ACH: 'ach', CHECK: 'check', INTERNATIONAL: 'intl_wire', WIRE: 'intl_wire', VCARD: 'card', VIRTUAL_CARD: 'card', RPPS: 'ach', WALLET: 'other' }
export function methodOf(disbursementType: unknown): PayMethod {
  const t = String(disbursementType ?? '').toUpperCase()
  if (METHOD_OF[t]) return METHOD_OF[t]
  // BILL has more names than it documents; read the kind from the name.
  if (/WIRE|SWIFT|INTERNATIONAL|INTL|FX|LOCAL_TRANSFER/.test(t)) return 'intl_wire'
  if (/CHECK|CHEQUE/.test(t)) return 'check'
  if (/ACH|EPAY|E_PAY/.test(t)) return 'ach'
  if (/CARD/.test(t)) return 'card'
  return 'other'
}

/** What BILL offers for paying this vendor this amount from the chosen bank: date, arrival and its fee. */
export async function billPayOptions(api: BillApi, vendorId: string, amountCents: number, fundingAccountId: string) {
  const data = await api<any>('GET', `/v3/payments/options?vendorId=${encodeURIComponent(vendorId)}&amount=${dollars(amountCents)}`)
  const bank = (data?.fundingOptions?.banks ?? []).find((b: any) => String(b.id) === fundingAccountId) ?? data?.fundingOptions?.banks?.[0]
  return {
    available: bank ? bank.available !== false : false,
    reason: bank?.reason ?? null,
    processDate: bank?.processDate ?? null,
    deliveryDate: bank?.deliveryDate ?? null,
    feeCents: bank?.fee != null ? cents(bank.fee) : null
  }
}

/** The bill's twin at BILL, made the first time it is paid there. */
async function billAtBill(db: Db | Tx, api: BillApi, billId: string, vendorId: string) {
  const [bill] = await db.select().from(bills).where(eq(bills.id, billId)).limit(1)
  if (!bill) throw fail(404, 'Bill not found')
  if (bill.billExternalId) {
    // Someone may have deleted it at BILL since; then it is added again.
    const there = await api<any>('GET', `/v3/bills/${encodeURIComponent(bill.billExternalId)}`).catch((e: any) => {
      if (e?.billStatus === 404) return null
      throw e
    })
    if (there && !there.archived) return bill.billExternalId
  }
  const lines = await db.select().from(billLines).where(eq(billLines.billId, billId)).orderBy(asc(billLines.position))
  const made = await api<any>('POST', '/v3/bills', {
    vendorId,
    dueDate: bill.dueOn ?? firmToday(),
    invoice: { invoiceNumber: (bill.number || `JL-${bill.id.slice(0, 8)}`).slice(0, 100), invoiceDate: bill.billedOn },
    description: bill.number ? undefined : 'Entered in JL Practice Manager',
    billLineItems: lines.map(l => ({ amount: dollars(l.amountCents), description: (l.description || 'Bill line').slice(0, 4000) }))
  })
  await db.update(bills).set({ billExternalId: String(made.id), updatedAt: new Date() }).where(eq(bills.id, billId))
  return String(made.id)
}

/**
 * Puts a bill into BILL without paying it, to be reviewed and paid there.
 * The payment reaches the books when BILL's withdrawal arrives on the Bank
 * tab and is matched to this bill, as for any payment made outside the app.
 */
export async function sendBillToBill(db: Db, c: BillConnection, billId: string, session?: { api: BillApi }) {
  if (!c.secrets) throw fail(409, 'BILL is not connected. Add it under Settings, Integrations.')
  const [bill] = await db.select({ bill: bills, billVendorId: contacts.billVendorId, vendor: contacts.displayName })
    .from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(eq(bills.id, billId)).limit(1)
  if (!bill) throw fail(404, 'Bill not found')
  if (bill.bill.status !== 'open') throw fail(409, bill.bill.status === 'void' ? 'This bill is void.' : 'This bill is already paid.')
  if (bill.bill.currency !== 'USD') throw fail(409, `This expense is in ${bill.bill.currency}. BILL is only used here for dollar payments: pay it with Wise, or pay it elsewhere and record the payment.`)
  if (!bill.billVendorId) throw fail(409, `Link ${bill.vendor} to a vendor at BILL first.`)
  if (bill.bill.billExternalId) return { billExternalId: bill.bill.billExternalId, already: true }
  const { api } = session ?? await billComSession(c)
  return { billExternalId: await billAtBill(db, api, billId, bill.billVendorId), already: false }
}

/**
 * Asks BILL to pay a bill. Nothing is posted to the books yet: the payment is
 * kept as an order, and is recorded on the bill when BILL takes the money
 * from the operating account.
 */
export async function sendBillPayment(db: Db, c: BillConnection, billId: string, input: BillPayInput, userId: string | null, session?: { api: BillApi, trusted: boolean }) {
  if (!billComReady(c)) throw fail(409, 'Finish setting up BILL under Settings, Integrations first.')
  const [bill] = await db.select({ bill: bills, billVendorId: contacts.billVendorId, vendor: contacts.displayName })
    .from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(eq(bills.id, billId)).limit(1)
  if (!bill) throw fail(404, 'Bill not found')
  if (bill.bill.status !== 'open') throw fail(409, bill.bill.status === 'void' ? 'This bill is void.' : 'This bill is already paid.')
  if (bill.bill.currency !== 'USD') throw fail(409, `This expense is in ${bill.bill.currency}. BILL is only used here for dollar payments: pay it with Wise, or pay it elsewhere and record the payment.`)
  if (!bill.billVendorId) throw fail(409, `Link ${bill.vendor} to a vendor at BILL first.`)
  const pending = await openOrderCents(db, billId)
  const owed = bill.bill.totalCents - bill.bill.paidCents - pending
  if (input.amountCents > owed) throw fail(400, pending ? 'That is more than is left once the payments already sent to BILL go out.' : 'That is more than the balance due on this bill.')
  if (input.processOn < firmToday()) throw fail(400, 'Choose today or a later date.')

  const { api, trusted } = session ?? await billComSession(c, { trusted: true })
  if (!trusted && c.settings.environment === 'production') throw fail(409, 'BILL needs a code from your phone before it will pay. Use "Trust this computer" under Settings, Integrations.')
  const vendor = await getBillVendor(api, bill.billVendorId)
  if (vendor.currency !== 'USD') throw fail(409, `${bill.vendor} is set up at BILL to be paid in ${vendor.currency}. Paying in another currency from here is not built yet; pay this one in BILL and record it from the bank line.`)
  const externalBillId = await billAtBill(db, api, billId, vendor.id)
  const made = await api<any>('POST', '/v3/payments', {
    vendorId: vendor.id,
    billId: externalBillId,
    amount: dollars(input.amountCents),
    processDate: input.processOn,
    fundingAccount: { type: 'BANK_ACCOUNT', id: c.settings.fundingAccountId },
    processingOptions: { requestPayFaster: false, createBill: false },
    description: (bill.bill.number ? `Invoice ${bill.bill.number}` : 'Payment').slice(0, 70)
  })
  const method = methodOf(made.disbursementType) === 'other' ? input.method : methodOf(made.disbursementType)
  const fees = await loadPaymentFees(db)
  const [order] = await db.insert(vendorPaymentOrders).values({
    billId, provider: 'bill', externalId: String(made.id), amountCents: input.amountCents,
    feeCents: feeFor(fees.bill[method], input.amountCents), method,
    processOn: made.processDate ?? input.processOn, status: 'scheduled',
    providerStatus: made.singleStatus ?? made.status ?? null, createdBy: userId
  }).returning()
  return order!
}

/** BILL's answer to a bulk payment: its payments, each with the bills it pays. */
function bulkPayments(made: any): any[] {
  if (Array.isArray(made)) return made
  return Array.isArray(made?.payments) ? made.payments : made?.id ? [made] : []
}

/** The bills one BILL payment pays, with what it pays on each. */
function partsOf(p: any): { billId: string, amount: number }[] {
  return Array.isArray(p?.billPayments) && p.billPayments.length
    ? p.billPayments.map((x: any) => ({ billId: String(x.billId), amount: Number(x.amount) }))
    : p?.billId ? [{ billId: String(p.billId), amount: Number(p.amount) }] : []
}

/**
 * Keeps one BILL payment as an order for each bill it pays. The fee BILL
 * charges for the payment is divided across them by amount, and a payment of
 * several bills gets a group so its one withdrawal finds them all.
 */
async function keepOrders(db: Db | Tx, p: any, billIdOf: (externalBillId: string) => string | undefined, fallbackMethod: PayMethod, processOn: string, userId: string | null) {
  const parts = partsOf(p).map(x => ({ ...x, ours: billIdOf(x.billId), amountCents: Math.round(x.amount * 100) })).filter(x => x.ours && x.amountCents > 0)
  if (!parts.length) return []
  const method = methodOf(p.disbursementType) === 'other' ? fallbackMethod : methodOf(p.disbursementType)
  const total = parts.reduce((n, x) => n + x.amountCents, 0)
  const fees = splitByWeight(method === 'other' ? 0 : feeFor((await loadPaymentFees(db)).bill[method], total), parts.map(x => x.amountCents))
  const paymentGroup = parts.length > 1 ? randomUUID() : null
  return await db.insert(vendorPaymentOrders).values(parts.map((x, i) => ({
    billId: x.ours!, provider: 'bill', externalId: String(p.id), amountCents: x.amountCents, feeCents: fees[i]!, method, paymentGroup,
    processOn: String(p.processDate ?? processOn).slice(0, 10), status: 'scheduled' as const,
    providerStatus: p.singleStatus ?? p.status ?? null, createdBy: userId
  }))).onConflictDoNothing().returning()
}

/**
 * Asks BILL to pay several bills at once. BILL pays each vendor's bills in
 * one payment when the vendor is set at BILL to combine payments (up to 35
 * bills each); otherwise it makes one payment per bill. Either way nothing
 * is posted until BILL takes the money, as for a single bill.
 */
export async function sendBillPayments(db: Db, c: BillConnection, input: BillPayManyInput, userId: string | null, session?: { api: BillApi, trusted: boolean }) {
  if (!billComReady(c)) throw fail(409, 'Finish setting up BILL under Settings, Integrations first.')
  if (new Set(input.bills.map(b => b.billId)).size !== input.bills.length) throw fail(400, 'The same expense was chosen twice.')
  if (input.processOn < firmToday()) throw fail(400, 'Choose today or a later date.')
  const rows = await db.select({ bill: bills, billVendorId: contacts.billVendorId, vendor: contacts.displayName })
    .from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(inArray(bills.id, input.bills.map(b => b.billId)))
  if (rows.length !== input.bills.length) throw fail(404, 'One of the expenses is no longer there.')
  const byId = new Map(rows.map(r => [r.bill.id, r]))
  for (const part of input.bills) {
    const r = byId.get(part.billId)!
    const name = `${r.vendor}${r.bill.number ? ` No. ${r.bill.number}` : ''}`
    if (r.bill.status !== 'open') throw fail(409, `${name} is ${r.bill.status === 'void' ? 'deleted' : 'already paid'}.`)
    if (r.bill.currency !== 'USD') throw fail(409, `${name} is in ${r.bill.currency}. BILL is only used here for dollar payments: pay it with Wise.`)
    if (!r.billVendorId) throw fail(409, `Link ${r.vendor} to a vendor at BILL first: open one of its expenses and choose Pay with BILL.`)
    const owed = r.bill.totalCents - r.bill.paidCents - await openOrderCents(db, r.bill.id)
    if (part.amountCents > owed) throw fail(400, `That is more than is left to pay on ${name}.`)
  }

  const { api, trusted } = session ?? await billComSession(c, { trusted: true })
  if (!trusted && c.settings.environment === 'production') throw fail(409, 'BILL needs a code from your phone before it will pay. Use "Trust this computer" under Settings, Integrations.')
  const vendorIds = [...new Set(rows.map(r => r.billVendorId!))]
  for (const id of vendorIds) {
    const v = await getBillVendor(api, id)
    if (v.currency !== 'USD') throw fail(409, `${rows.find(r => r.billVendorId === id)!.vendor} is set up at BILL to be paid in ${v.currency}. Pay those in BILL and record them from the bank line.`)
  }
  const external = new Map<string, string>()
  for (const part of input.bills) external.set(await billAtBill(db, api, part.billId, byId.get(part.billId)!.billVendorId!), part.billId)
  const ours = new Map([...external].map(([ext, id]) => [id, ext]))
  const made = await api<any>('POST', '/v3/payments/bulk', {
    processDate: input.processOn,
    // Naming the vendor lets BILL combine their bills into one payment.
    fundingAccount: { type: 'BANK_ACCOUNT', id: c.settings.fundingAccountId, ...(vendorIds.length === 1 ? { vendorId: vendorIds[0] } : {}) },
    payments: input.bills.map(b => ({ billId: ours.get(b.billId)!, amount: dollars(b.amountCents) }))
  })
  const orders = []
  for (const p of bulkPayments(made)) orders.push(...await keepOrders(db, p, ext => external.get(ext), input.method, input.processOn, userId))
  if (!orders.length) throw fail(502, 'BILL accepted the payment but did not say which bills it pays. Press Check now on one of the expenses in a few minutes.')
  return orders
}

/** What is already on its way through BILL for a bill, so it is not paid twice. */
async function openOrderCents(db: Db | Tx, billId: string) {
  const [r] = await db.select({ cents: sql<number>`coalesce(sum(${vendorPaymentOrders.amountCents}), 0)::int` }).from(vendorPaymentOrders)
    .where(and(eq(vendorPaymentOrders.billId, billId), inArray(vendorPaymentOrders.status, ['scheduled', 'processing'])))
  return Number(r?.cents ?? 0)
}

export async function cancelBillPayment(db: Db, c: BillConnection, orderId: string) {
  const [order] = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.id, orderId)).limit(1)
  if (!order || order.provider !== 'bill') throw fail(404, 'Payment not found')
  if (order.status !== 'scheduled') throw fail(409, 'Only a payment BILL has not started can be cancelled here.')
  const { api } = await billComSession(c, { trusted: true })
  await api('POST', `/v3/payments/${encodeURIComponent(order.externalId)}/cancel`, {})
  // A payment of several bills is cancelled for all of them.
  const all = await db.update(vendorPaymentOrders).set({ status: 'canceled', providerStatus: 'CANCELED', updatedAt: new Date() })
    .where(and(eq(vendorPaymentOrders.provider, 'bill'), eq(vendorPaymentOrders.externalId, order.externalId), eq(vendorPaymentOrders.status, 'scheduled'))).returning()
  return all.find(o => o.id === orderId) ?? all[0]!
}

// ── Keeping BILL in step with changes here ─────────────────────────────────

/**
 * Before a bill is voided or changed here: a payment BILL is already making
 * stops it; a scheduled one is cancelled when voiding and stops a change; and
 * the bill's copy at BILL is removed, so BILL never holds a bill that differs
 * from ours. Returns whether the bill was at BILL, so a changed bill can be
 * added again once saved.
 */
export async function releaseFromBill(db: Db, c: BillConnection, billId: string, kind: 'void' | 'edit') {
  const [bill] = await db.select().from(bills).where(eq(bills.id, billId)).limit(1)
  if (!bill || bill.status !== 'open' || bill.paidCents > 0) return { wasAtBill: false } // the save or void refuses it with its own reason
  const all = await db.select().from(vendorPaymentOrders)
    .where(and(eq(vendorPaymentOrders.billId, billId), inArray(vendorPaymentOrders.status, ['scheduled', 'processing'])))
  if (all.some(o => o.provider === 'wise')) throw fail(409, 'A Wise transfer for this bill has not finished. Cancel it under "Through Wise", or press Check now, before changing the bill.')
  const orders = all.filter(o => o.provider === 'bill')
  if (orders.some(o => o.status === 'processing')) throw fail(409, 'BILL is already sending a payment for this bill, so it cannot be changed or voided now.')
  if (orders.length && kind === 'edit') throw fail(409, 'A payment for this bill is scheduled at BILL. Cancel it under "Through BILL" before changing the bill.')
  if (!orders.length && !bill.billExternalId) return { wasAtBill: false }
  if (!c.secrets) {
    if (orders.length) throw fail(409, 'A payment for this bill is scheduled at BILL, but BILL is not connected here. Cancel it in BILL first.')
    await db.update(bills).set({ billExternalId: null, updatedAt: new Date() }).where(eq(bills.id, billId))
    return { wasAtBill: false }
  }
  for (const o of orders) await cancelBillPayment(db, c, o.id)
  if (bill.billExternalId) {
    const { api } = await billComSession(c)
    await api('POST', `/v3/bills/${encodeURIComponent(bill.billExternalId)}/archive`, {}).catch((e: any) => {
      if (e?.billStatus === 404) return null // already gone at BILL
      throw e
    })
    await db.update(bills).set({ billExternalId: null, updatedAt: new Date() }).where(eq(bills.id, billId))
  }
  return { wasAtBill: !!bill.billExternalId }
}

// ── Checking on payments ───────────────────────────────────────────────────

/**
 * Finds payments scheduled in BILL itself for bills that were added to BILL
 * from here, and keeps each one as an order, as if it had been sent from
 * here. Nothing is posted: the bill shows the payment as scheduled, and the
 * usual check records it once BILL takes the money from the bank. BILL's
 * payments cannot be looked up by bill, so each vendor's recent payments are
 * read and matched to our bills.
 */
export async function discoverBillPayments(db: Db, api: BillApi) {
  const open = await db.select({ id: bills.id, externalId: bills.billExternalId, totalCents: bills.totalCents, paidCents: bills.paidCents, billVendorId: contacts.billVendorId })
    .from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId))
    .where(and(eq(bills.status, 'open'), sql`${bills.billExternalId} is not null`, sql`${contacts.billVendorId} is not null`)).limit(200)
  if (!open.length) return { found: [] as string[], problems: [] as string[] }
  const known = new Set((await db.select({ id: vendorPaymentOrders.externalId }).from(vendorPaymentOrders)).map(o => o.id))
  const byExternal = new Map(open.map(b => [b.externalId!, b]))
  const fees = await loadPaymentFees(db)
  const found: string[] = []
  const problems: string[] = []
  for (const vendorId of new Set(open.map(b => b.billVendorId!))) {
    let list: any
    try {
      list = await api('GET', `/v3/payments?max=100&sort=createdTime:desc&filters=${encodeURIComponent(`vendorId:eq:${vendorId}`)}`)
    }
    catch (e: any) {
      problems.push(`Payments for BILL vendor ${vendorId}: ${e?.statusMessage ?? e?.message}`)
      continue
    }
    for (const p of (list?.results ?? []) as any[]) {
      if (!p?.id || known.has(String(p.id))) continue
      const status = String(p.singleStatus ?? p.status ?? '')
      const state = billPaymentState(status)
      if (state === 'canceled' || state === 'failed') continue
      let ok = true
      for (const part of partsOf(p)) {
        const bill = byExternal.get(part.billId)
        if (!bill || !(part.amount > 0)) continue
        const owed = bill.totalCents - bill.paidCents - await openOrderCents(db, bill.id)
        if (Math.round(part.amount * 100) > owed) {
          problems.push(`BILL has a payment of ${part.amount.toFixed(2)} for a bill with ${(owed / 100).toFixed(2)} left to pay here; record it from the Bank tab.`)
          ok = false
        }
      }
      if (ok) {
        const made = await keepOrders(db, p, ext => byExternal.get(ext)?.id, 'other', firmToday(), null)
        found.push(...made.map(o => o.id))
      }
      known.add(String(p.id))
    }
  }
  return { found, problems }
}

/**
 * Asks BILL about every payment still on its way. One that has left the bank
 * is recorded on its bill, with its fee, dated the day BILL took the money,
 * and waits for that withdrawal on the Bank tab. A failure or return is
 * flagged on the bill for a person to sort out; nothing is reversed by itself.
 */
export async function syncVendorPayments(db: Db, api: BillApi, settings: BillSettings) {
  const open = await db.select().from(vendorPaymentOrders).where(and(eq(vendorPaymentOrders.provider, 'bill'), inArray(vendorPaymentOrders.status, ['scheduled', 'processing', 'paid'])))
    .orderBy(asc(vendorPaymentOrders.createdAt)).limit(500)
  const recorded: string[] = []
  const problems: string[] = []
  const today = firmToday()
  // One BILL payment can pay several bills; it is asked about once.
  const asked = new Map<string, any>()
  for (const order of open) {
    // A payment already recorded only needs watching until it clears or bounces.
    if (order.status === 'paid' && ['CLEARED', 'DELIVERED'].includes(order.providerStatus ?? '')) continue
    let p: any
    try {
      p = asked.get(order.externalId) ?? await api('GET', `/v3/payments/${encodeURIComponent(order.externalId)}`)
      asked.set(order.externalId, p)
    }
    catch (e: any) {
      problems.push(`Payment ${order.externalId}: ${e?.statusMessage ?? e?.message}`)
      continue
    }
    const status = String(p.singleStatus ?? p.status ?? '')
    const state = billPaymentState(status)
    const method = (methodOf(p.disbursementType) === 'other' ? order.method : methodOf(p.disbursementType)) as PayMethod
    try {
      await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.id, order.id)).for('update').limit(1)
      if (!locked) return
      const patch: Partial<typeof vendorPaymentOrders.$inferInsert> = { providerStatus: status || null, checkedAt: new Date(), updatedAt: new Date(), method }
      // BILL may name the kind of payment only once it is under way; the fee follows it.
      if (locked.method !== method && !locked.billPaymentId && method !== 'other') {
        const rule = (await loadPaymentFees(tx)).bill[method]
        if (locked.paymentGroup) {
          // A payment of several bills has one fee, shared across them by amount.
          const group = await tx.select({ id: vendorPaymentOrders.id, amountCents: vendorPaymentOrders.amountCents }).from(vendorPaymentOrders)
            .where(eq(vendorPaymentOrders.paymentGroup, locked.paymentGroup)).orderBy(asc(vendorPaymentOrders.id))
          const shares = splitByWeight(feeFor(rule, group.reduce((n, o) => n + o.amountCents, 0)), group.map(o => o.amountCents))
          patch.feeCents = shares[group.findIndex(o => o.id === locked.id)] ?? 0
        }
        else patch.feeCents = feeFor(rule, locked.amountCents)
        locked.feeCents = patch.feeCents
      }
      if (state === 'out' && !locked.billPaymentId && locked.status !== 'paid') {
        const processOn = String(p.processDate ?? locked.processOn).slice(0, 10)
        const paidOn = processOn > today ? today : processOn
        const done = await payBill(tx, locked.billId, {
          paidOn, amountCents: locked.amountCents, bankAccountId: settings.bankAccountId!,
          reference: `BILL ${p.confirmationNumber ?? locked.externalId}`.slice(0, 120), method, feeCents: locked.feeCents, paymentGroup: locked.paymentGroup
        }, locked.createdBy)
        Object.assign(patch, { status: 'paid', billPaymentId: done.payment.id })
        recorded.push(locked.id)
      }
      else if (state === 'failed' || state === 'canceled') {
        if (locked.status === 'paid') {
          patch.problem = `BILL now says ${status}. The payment is still recorded on the bill; check BILL and remove it from the bill if the money came back.`
          problems.push(patch.problem)
        }
        else {
          patch.status = state
          if (state === 'failed') patch.problem = `BILL could not send this payment (${status}). See BILL for what to fix.`
        }
      }
      else if (state === 'scheduled' && locked.status === 'scheduled' && /FUNDING_STARTED|READY_TO_FUND/.test(status)) {
        patch.status = 'processing'
      }
      await tx.update(vendorPaymentOrders).set(patch).where(eq(vendorPaymentOrders.id, locked.id))
      })
    }
    catch (e: any) {
      // Most often the bill was paid another way meanwhile. Say so on the payment and keep going.
      const why = `BILL says this payment went out (${status}), but it could not be recorded on the bill: ${e?.statusMessage ?? e?.message}`
      problems.push(why)
      await db.update(vendorPaymentOrders).set({ problem: why, providerStatus: status || null, checkedAt: new Date(), updatedAt: new Date() }).where(eq(vendorPaymentOrders.id, order.id))
    }
  }
  return { checked: open.length, recorded, problems }
}

/** Payments asked of BILL for one bill, newest first, for the bill's window. */
export async function billOrders(db: Db | Tx, billId: string) {
  return await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.billId, billId)).orderBy(sql`${vendorPaymentOrders.createdAt} desc`)
}
