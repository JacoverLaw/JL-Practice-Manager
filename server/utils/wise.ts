import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { bankAccounts, bankRules, billLines, bills, contacts, integrations, ledgerAccounts, vendorPaymentOrders } from '../db/schema'
import { WiseSettings, rescaleLines, wiseTransferState, type WisePayInput, type WiseQuoteInput } from '#shared/vendorPayments'
import { decryptSecret, encryptSecret } from './crypto'
import { getSetting, putSetting, deleteSetting } from './settings'
import { firmToday, ledgerFail } from './ledger'
import { payBill, saveBill } from './bills'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const fail = ledgerFail

/**
 * Wise pays the firm's foreign vendors from the firm's Wise USD balance, in
 * USD or in the vendor's own currency. The vendor's bank details are saved
 * at Wise as a recipient, never here; the app links the vendor to that
 * recipient, asks Wise for a quote (rate and fee), and on the person's word
 * creates the transfer and pays it from the balance.
 *
 * In the books the Wise balance is a bank account of its own. Topping it up
 * from Chase is a transfer between the two (a bank rule files the Chase line),
 * and each vendor payment is recorded from the Wise balance as soon as Wise
 * takes the money from it, with Wise's fee on its own line, passed on to the
 * client when the bill is a client cost. The Mini asks Wise how each transfer
 * stands afterwards, so no public web address is needed.
 */

export const WISE_URLS = {
  production: 'https://api.wise.com',
  sandbox: 'https://api.wise-sandbox.com'
} as const

/**
 * Wise names its API by version (2026Q4) and still answers the older paths
 * (/v1, /v2, /v3, /v4). The app tries the dated paths first and keeps to the
 * older ones only if Wise does not know the dated ones.
 */
const DATED = '/2026Q4'
type Style = 'dated' | 'legacy'
export const wisePaths = (style: Style) => style === 'dated'
  ? {
      profiles: () => `${DATED}/profiles`,
      balances: (p: string) => `${DATED}/profiles/${p}/balances?types=STANDARD`,
      recipients: (p: string, seek?: number | null) => `${DATED}/accounts?profileId=${p}&size=20${seek ? `&seekPosition=${seek}` : ''}`,
      recipient: (id: string) => `${DATED}/accounts/${id}`,
      quotes: (p: string) => `${DATED}/profiles/${p}/quotes`,
      transfers: () => `${DATED}/transfers`,
      transfer: (id: string) => `${DATED}/transfers/${id}`,
      cancel: (id: string) => `${DATED}/transfers/${id}/cancel`,
      fund: (p: string, id: string) => `${DATED}/profiles/${p}/transfers/${id}/payments`
    }
  : {
      profiles: () => '/v2/profiles',
      balances: (p: string) => `/v4/profiles/${p}/balances?types=STANDARD`,
      recipients: (p: string, seek?: number | null) => `/v2/accounts?profileId=${p}&size=20${seek ? `&seekPosition=${seek}` : ''}`,
      recipient: (id: string) => `/v2/accounts/${id}`,
      quotes: (p: string) => `/v3/profiles/${p}/quotes`,
      transfers: () => '/v1/transfers',
      transfer: (id: string) => `/v1/transfers/${id}`,
      cancel: (id: string) => `/v1/transfers/${id}/cancel`,
      fund: (p: string, id: string) => `/v3/profiles/${p}/transfers/${id}/payments`
    }

interface Secrets { token: string, style?: Style }

// ── Settings and the token ─────────────────────────────────────────────────

export async function loadWise(db: Db | Tx) {
  const parsed = WiseSettings.safeParse(await getSetting(db, 'wise') ?? {})
  const settings = parsed.success ? parsed.data : WiseSettings.parse({})
  const [row] = await db.select().from(integrations).where(eq(integrations.key, 'wise')).limit(1)
  const secrets = row?.secretsEnc ? JSON.parse(decryptSecret(row.secretsEnc)) as Secrets : null
  return { settings, secrets, accountLabel: row?.accountLabel ?? null, connectedAt: row?.connectedAt ?? null }
}
export type WiseConnection = Awaited<ReturnType<typeof loadWise>>

export async function saveWise(db: Db | Tx, settings: WiseSettings, secrets: Secrets | null, label?: string | null) {
  await putSetting(db, 'wise', settings)
  const values: Partial<typeof integrations.$inferInsert> = { updatedAt: new Date() }
  if (secrets) Object.assign(values, { secretsEnc: encryptSecret(JSON.stringify(secrets)), connectedAt: new Date() })
  if (label !== undefined) values.accountLabel = label
  await db.insert(integrations).values({ key: 'wise', ...values }).onConflictDoUpdate({ target: integrations.key, set: values })
}

export async function forgetWise(db: Db | Tx) {
  await db.delete(integrations).where(eq(integrations.key, 'wise'))
  await deleteSetting(db, 'wise')
}

/** Ready to pay: a token, the business profile, its USD balance, and that balance's account in the books. */
export const wiseReady = (c: WiseConnection) => !!c.secrets && !!c.settings.profileId && !!c.settings.balanceId && !!c.settings.bankAccountId

// ── Calling Wise ───────────────────────────────────────────────────────────

/** One call to Wise with the firm's token. Tests pass a stand-in. */
export type WiseApi = <T = any>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => Promise<T>

function explain(status: number, data: any) {
  const e = Array.isArray(data?.errors) ? data.errors[0] : data
  const code = String(e?.code ?? data?.error ?? '')
  const said = String(e?.message ?? data?.message ?? data?.error_description ?? '').slice(0, 240)
  if (status === 401) return fail(409, 'Wise did not accept the API token. Make a new one in Wise (Settings, Developer tools, API tokens, with full access) and enter it under Settings, Integrations.')
  if (status === 403) return fail(409, `Wise refused this with the current token${said ? ` ("${said}")` : ''}. The token needs full access, not read only.`)
  if (status === 429) return fail(503, 'Wise asked us to slow down. Try again in a minute.')
  return fail(status >= 500 ? 502 : 400, `Wise returned an error: ${said || `status ${status}`}${code && !said.includes(code) ? ` (${code})` : ''}`)
}

export function wiseApi(token: string, environment: WiseSettings['environment']): WiseApi {
  // JLPM_WISE_URL points at a stand-in when trying the app out; never set on the Mini.
  const base = process.env.JLPM_WISE_URL || WISE_URLS[environment]
  return async (method, path, body) => {
    let res: Response
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json', 'accept': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000)
      })
    }
    catch {
      throw fail(502, 'Wise could not be reached. Check the internet connection and try again.')
    }
    const text = await res.text()
    let data: any = null
    try {
      data = text ? JSON.parse(text) : null
    }
    catch { /* not JSON */ }
    if (!res.ok) throw Object.assign(explain(res.status, data), { wiseStatus: res.status })
    return data
  }
}

/** The caller and paths for a saved connection. */
export function wiseSession(c: WiseConnection) {
  if (!c.secrets) throw fail(409, 'Wise is not connected. Add it under Settings, Integrations.')
  return { api: wiseApi(c.secrets.token, c.settings.environment), paths: wisePaths(c.secrets.style ?? 'dated') }
}

// ── Profiles and balances ──────────────────────────────────────────────────

export interface WiseProfile { id: string, type: string, name: string }
export interface WiseBalance { id: string, currency: string, valueCents: number }

/** The profiles the token can use, finding which path style Wise answers. */
export async function wiseProfiles(api: WiseApi): Promise<{ style: Style, profiles: WiseProfile[] }> {
  let style: Style = 'dated'
  let list: any
  try {
    list = await api('GET', wisePaths('dated').profiles())
  }
  catch (e: any) {
    if (e?.wiseStatus !== 404) throw e
    style = 'legacy'
    list = await api('GET', wisePaths('legacy').profiles())
  }
  const profiles = (Array.isArray(list) ? list : list?.content ?? []).map((p: any) => ({
    id: String(p.id),
    type: String(p.type ?? '').toUpperCase(),
    name: String(p.businessName ?? p.details?.name ?? p.fullName ?? ([p.details?.firstName, p.details?.lastName].filter(Boolean).join(' ') || 'Wise profile'))
  }))
  return { style, profiles }
}

const readBalances = (body: any): WiseBalance[] => {
  const list: any[] = Array.isArray(body) ? body : body?.content ?? body?.balances ?? body?.items ?? []
  return list.map(b => ({
    id: String(b.id ?? b.balanceId ?? ''),
    currency: String(b.currency ?? b.amount?.currency ?? b.cashAmount?.currency ?? '').toUpperCase(),
    valueCents: Math.round(Number(b.amount?.value ?? b.cashAmount?.value ?? b.value ?? 0) * 100)
  })).filter(b => b.id)
}

/**
 * The profile's balances. If the first answer has no USD balance, the older
 * path is asked too, since the two have not always listed the same balances.
 */
export async function wiseBalances(api: WiseApi, paths: ReturnType<typeof wisePaths>, profileId: string): Promise<WiseBalance[]> {
  const first = readBalances(await api<any>('GET', paths.balances(profileId)))
  if (first.some(b => b.currency === 'USD')) return first
  const legacy = wisePaths('legacy').balances(profileId)
  if (legacy === paths.balances(profileId)) return first
  try {
    const second = readBalances(await api<any>('GET', legacy))
    return second.some(b => b.currency === 'USD') ? second : (first.length ? first : second)
  }
  catch {
    return first
  }
}

/**
 * The account in the books that stands for the Wise USD balance, made the
 * first time Wise is connected, with a bank rule that files a Chase line
 * mentioning Wise as a top-up of that balance.
 */
export async function ensureWiseBankAccount(tx: Tx) {
  const [existing] = await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.name, 'Wise USD balance')).limit(1)
  if (existing) return existing.id
  const codes = new Set((await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts)).map(a => a.code))
  const code = ['1010', '1020', '1030', '1040', '1060', '1070', '1080', '1090'].find(c => !codes.has(c))
  if (!code) throw fail(409, 'There is no free account number between 1010 and 1090 for the Wise balance.')
  const [ledger] = await tx.insert(ledgerAccounts).values({ code, name: 'Wise USD balance', type: 'asset' }).returning()
  const [bank] = await tx.insert(bankAccounts).values({ name: 'Wise USD balance', kind: 'checking', ledgerAccountId: ledger!.id }).returning()
  const [operating] = await tx.select({ id: bankAccounts.id }).from(bankAccounts).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, bankAccounts.ledgerAccountId))
    .where(eq(ledgerAccounts.systemKey, 'operating_bank')).limit(1)
  if (operating) await tx.insert(bankRules).values({ contains: 'WISE', direction: 'out', bankAccountId: operating.id, accountId: ledger!.id })
  return bank!.id
}

// ── Recipients ─────────────────────────────────────────────────────────────

export interface WiseRecipient { id: string, name: string, currency: string, country: string | null, summary: string | null }

const toRecipient = (r: any): WiseRecipient => ({
  id: String(r.id),
  name: String(r.name?.fullName ?? r.accountHolderName ?? r.fullName ?? ''),
  currency: String(r.currency ?? r.details?.currency ?? 'USD').toUpperCase(),
  country: r.country ?? r.details?.address?.country ?? null,
  summary: r.longAccountSummary ?? r.accountSummary ?? null
})

/** The recipients saved at Wise, those whose name has the words typed first. */
export async function findWiseRecipients(api: WiseApi, paths: ReturnType<typeof wisePaths>, profileId: string, name: string) {
  const out: WiseRecipient[] = []
  let seek: number | null = null
  for (let page = 0; page < 10; page++) {
    const data: any = await api('GET', paths.recipients(profileId, seek))
    const rows = Array.isArray(data) ? data : data?.content ?? []
    out.push(...rows.filter((r: any) => r.active !== false).map(toRecipient))
    seek = Array.isArray(data) ? null : data?.seekPositionForNext ?? null
    if (!seek || rows.length === 0) break
  }
  const words = name.toLowerCase().split(/\s+/).filter(Boolean)
  const hits = (r: WiseRecipient) => words.filter(w => r.name.toLowerCase().includes(w)).length
  return out.sort((a, b) => hits(b) - hits(a) || a.name.localeCompare(b.name))
}

export async function getWiseRecipient(api: WiseApi, paths: ReturnType<typeof wisePaths>, id: string) {
  return toRecipient(await api('GET', paths.recipient(id)))
}

export async function linkWiseRecipient(db: Db | Tx, api: WiseApi, paths: ReturnType<typeof wisePaths>, contactId: string, recipientId: string) {
  const r = await getWiseRecipient(api, paths, recipientId)
  await db.update(contacts).set({ wiseRecipientId: r.id, updatedAt: new Date() }).where(eq(contacts.id, contactId))
  return r
}

// ── Quotes ─────────────────────────────────────────────────────────────────

export interface WiseQuote {
  id: string
  /** Dollars the vendor's side costs, without Wise's fee. */
  amountCents: number
  feeCents: number
  /** Dollars taken from the balance: the amount and the fee. */
  totalCents: number
  targetCurrency: string
  targetAmount: number
  rate: number
  expiresAt: string | null
}

/** Wise's price for paying a recipient from the USD balance: the rate, the fee and the dollars in all. */
export async function wiseQuote(api: WiseApi, paths: ReturnType<typeof wisePaths>, profileId: string, recipient: WiseRecipient, input: WiseQuoteInput): Promise<WiseQuote> {
  const usd = recipient.currency === 'USD'
  if (usd && !input.amountCents) throw fail(400, 'Enter the dollars to pay.')
  if (!usd && !input.targetAmount) throw fail(400, `Enter the amount in ${recipient.currency} from the vendor's invoice.`)
  const q = await api<any>('POST', paths.quotes(profileId), {
    sourceCurrency: 'USD',
    targetCurrency: recipient.currency,
    sourceAmount: null,
    targetAmount: usd ? input.amountCents! / 100 : input.targetAmount,
    targetAccount: Number(recipient.id),
    payOut: 'BANK_TRANSFER',
    preferredPayIn: 'BALANCE'
  })
  const options: any[] = q?.paymentOptions ?? []
  const option = options.find(o => o.payIn === 'BALANCE' && !o.disabled) ?? options.find(o => o.payIn === 'BALANCE')
  if (!option) throw fail(409, 'Wise did not offer to pay this from the balance.')
  if (option.disabled) throw fail(409, `Wise cannot pay this from the balance: ${option.disabledReason?.message ?? 'no reason given'}.`)
  const fee = Number(option.price?.total?.value?.amount ?? option.fee?.total ?? 0)
  const source = Number(option.sourceAmount ?? q.sourceAmount)
  const feeCents = Math.round(fee * 100)
  const totalCents = Math.round(source * 100)
  return {
    id: String(q.id),
    amountCents: totalCents - feeCents,
    feeCents,
    totalCents,
    targetCurrency: recipient.currency,
    targetAmount: Number(option.targetAmount ?? q.targetAmount),
    rate: Number(q.rate ?? 1),
    expiresAt: q.rateExpirationTime ?? null
  }
}

// ── Paying ─────────────────────────────────────────────────────────────────

/** What is already on its way for a bill through any service, so it is not paid twice. */
async function openOrderCents(db: Db | Tx, billId: string) {
  const [r] = await db.select({ cents: sql<number>`coalesce(sum(${vendorPaymentOrders.amountCents}), 0)::int` }).from(vendorPaymentOrders)
    .where(and(eq(vendorPaymentOrders.billId, billId), inArray(vendorPaymentOrders.status, ['scheduled', 'processing'])))
  return Number(r?.cents ?? 0)
}

/** Changes an unpaid bill's lines to a new total in proportion, keeping each line's matter cost. */
async function matchBillTo(tx: Tx, billId: string, totalCents: number, userId: string | null) {
  const [bill] = await tx.select().from(bills).where(eq(bills.id, billId)).for('update').limit(1)
  if (!bill) throw fail(404, 'Bill not found')
  if (bill.paidCents > 0) throw fail(409, 'This bill already has a payment on it, so its amount cannot be changed to match.')
  if (bill.billExternalId) throw fail(409, 'This bill is also at BILL. Remove it there before paying it through Wise.')
  const lines = await tx.select().from(billLines).where(eq(billLines.billId, billId)).orderBy(asc(billLines.position))
  const amounts = rescaleLines(lines.map(l => l.amountCents), totalCents)
  if (amounts.some(a => a <= 0)) throw fail(400, 'Changing the bill to that amount would leave a line at zero. Change the bill by hand.')
  await saveBill(tx, billId, {
    vendorId: bill.vendorId, number: bill.number, billedOn: bill.billedOn, dueOn: bill.dueOn, memo: bill.memo, paid: null, fileIds: [],
    lines: lines.map((l, i) => ({ accountId: l.accountId, description: l.description, amountCents: amounts[i]!, matterId: l.matterId, billable: undefined, category: undefined }))
  }, userId ?? bill.createdBy)
}

/**
 * Pays a bill through Wise at the quote the person saw: the transfer is made
 * and paid from the USD balance at once. When Wise takes the money the
 * payment and Wise's fee are recorded on the bill, from the Wise balance.
 * If the dollars differ from what is owed (a bill in another currency), the
 * bill is changed to match first, when the person asked for that.
 */
export async function sendWisePayment(db: Db, c: WiseConnection, billId: string, input: WisePayInput, userId: string | null, session?: ReturnType<typeof wiseSession>) {
  if (!wiseReady(c)) throw fail(409, 'Finish setting up Wise under Settings, Integrations first.')
  const { api, paths } = session ?? wiseSession(c)
  const profileId = c.settings.profileId!
  const [row] = await db.select({ bill: bills, recipientId: contacts.wiseRecipientId, vendor: contacts.displayName })
    .from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(eq(bills.id, billId)).limit(1)
  if (!row) throw fail(404, 'Bill not found')
  if (row.bill.status !== 'open') throw fail(409, row.bill.status === 'void' ? 'This bill is void.' : 'This bill is already paid.')
  if (!row.recipientId) throw fail(409, `Link ${row.vendor} to a recipient at Wise first.`)

  // The quote decides the dollars; read it back rather than trust what the screen sent.
  const q = await api<any>('GET', `${paths.quotes(profileId)}/${encodeURIComponent(input.quoteId)}`)
  const recipient = await getWiseRecipient(api, paths, row.recipientId)
  const option = (q?.paymentOptions ?? []).find((o: any) => o.payIn === 'BALANCE' && !o.disabled)
  if (!option) throw fail(409, 'That quote can no longer be paid from the balance. Get a new quote.')
  if (q.status && String(q.status).toUpperCase() === 'EXPIRED') throw fail(409, 'That quote has expired. Get a new quote.')
  if (q.targetAccount != null && String(q.targetAccount) !== recipient.id) throw fail(409, 'That quote is for a different recipient. Get a new quote.')
  const feeCents = Math.round(Number(option.price?.total?.value?.amount ?? option.fee?.total ?? 0) * 100)
  const amountCents = Math.round(Number(option.sourceAmount ?? q.sourceAmount) * 100) - feeCents
  if (!(amountCents > 0)) throw fail(400, 'That quote has no amount to pay.')

  const pending = await openOrderCents(db, billId)
  let owed = row.bill.totalCents - row.bill.paidCents - pending
  if (amountCents !== owed && recipient.currency !== 'USD' && input.matchBill && !pending) {
    await db.transaction(tx => matchBillTo(tx, billId, amountCents, userId))
    owed = amountCents
  }
  if (amountCents > owed) throw fail(400, `Wise would pay $${(amountCents / 100).toFixed(2)}, more than the $${(owed / 100).toFixed(2)} left on this bill. Tick "Change the bill to match" or change the bill first.`)

  const transfer = await api<any>('POST', paths.transfers(), {
    targetAccount: Number(recipient.id),
    quoteUuid: String(q.id),
    customerTransactionId: randomUUID(),
    details: { reference: (row.bill.number ? `Inv ${row.bill.number}` : 'Payment').replace(/[^A-Za-z0-9 \-]/g, '').slice(0, 18) }
  })
  const transferId = String(transfer.id)
  const [order] = await db.insert(vendorPaymentOrders).values({
    billId, provider: 'wise', externalId: `wise:${transferId}`, amountCents, feeCents, method: 'wise', processOn: firmToday(), status: 'scheduled',
    providerStatus: String(transfer.status ?? 'incoming_payment_waiting'), createdBy: userId,
    targetCurrency: recipient.currency, targetAmount: String(option.targetAmount ?? q.targetAmount ?? transfer.targetValue ?? ''), rate: String(q.rate ?? transfer.rate ?? 1)
  }).returning()

  let funded: any
  try {
    funded = await api<any>('POST', paths.fund(profileId, transferId), { type: 'BALANCE', balanceId: Number(c.settings.balanceId) })
  }
  catch (e: any) {
    // Not known whether Wise took the money: the next check reads the transfer and records it if so.
    await db.update(vendorPaymentOrders).set({ problem: `Paying it from the balance did not finish: ${e?.statusMessage ?? e?.message}. The next check with Wise sorts it out.`, updatedAt: new Date() }).where(eq(vendorPaymentOrders.id, order!.id))
    throw e
  }
  if (String(funded?.status).toUpperCase() === 'REJECTED') {
    await api('PUT', paths.cancel(transferId)).catch(() => null)
    const why = funded.errorCode === 'balance.insufficient-funds'
      ? 'There is not enough in the Wise USD balance. Top it up from Chase and try again.'
      : `Wise would not pay it from the balance (${funded.errorCode ?? 'no reason given'}).`
    await db.update(vendorPaymentOrders).set({ status: 'canceled', providerStatus: 'cancelled', problem: why, updatedAt: new Date() }).where(eq(vendorPaymentOrders.id, order!.id))
    throw fail(409, why)
  }
  try {
    // Paid from the balance: Wise is now processing it, whatever the transfer said when it was made.
    return await recordWiseOrder(db, c, order!.id, 'processing')
  }
  catch (e: any) {
    // The money has left the balance; keep the transfer and say why it is not on the bill yet.
    const why = `Wise has sent this, but it could not be recorded on the bill: ${e?.statusMessage ?? e?.message}. Record it by hand from the Wise balance, or press Check now once the bill is fixed.`
    const [after] = await db.update(vendorPaymentOrders).set({ problem: why, updatedAt: new Date() }).where(eq(vendorPaymentOrders.id, order!.id)).returning()
    return after!
  }
}

/** Records a funded transfer on its bill, from the Wise balance, once. */
async function recordWiseOrder(db: Db, c: WiseConnection, orderId: string, providerStatus: string) {
  return await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.id, orderId)).for('update').limit(1)
    if (!locked) throw fail(404, 'Payment not found')
    if (locked.billPaymentId) return locked
    const transferId = locked.externalId.replace(/^wise:/, '')
    const done = await payBill(tx, locked.billId, {
      paidOn: firmToday(), amountCents: locked.amountCents, bankAccountId: c.settings.bankAccountId!,
      reference: `Wise ${transferId}${locked.targetCurrency && locked.targetCurrency !== 'USD' ? ` (${Number(locked.targetAmount).toFixed(2)} ${locked.targetCurrency})` : ''}`.slice(0, 120),
      method: 'wise', feeCents: locked.feeCents
    }, locked.createdBy)
    const [after] = await tx.update(vendorPaymentOrders).set({ status: 'paid', billPaymentId: done.payment.id, providerStatus, problem: null, checkedAt: new Date(), updatedAt: new Date() })
      .where(eq(vendorPaymentOrders.id, orderId)).returning()
    return after!
  })
}

/** Cancels a transfer Wise has not been paid for yet. */
export async function cancelWisePayment(db: Db, c: WiseConnection, orderId: string) {
  const [order] = await db.select().from(vendorPaymentOrders).where(eq(vendorPaymentOrders.id, orderId)).limit(1)
  if (!order || order.provider !== 'wise') throw fail(404, 'Payment not found')
  if (order.status !== 'scheduled') throw fail(409, 'Only a Wise transfer that has not been paid yet can be cancelled here.')
  const { api, paths } = wiseSession(c)
  await api('PUT', paths.cancel(order.externalId.replace(/^wise:/, '')))
  const [after] = await db.update(vendorPaymentOrders).set({ status: 'canceled', providerStatus: 'cancelled', updatedAt: new Date() }).where(eq(vendorPaymentOrders.id, orderId)).returning()
  return after!
}

// ── Checking on transfers ──────────────────────────────────────────────────

/**
 * Asks Wise about every transfer still being watched. One Wise has taken
 * the money for (whose funding answer was lost) is recorded now; one that
 * was never paid for and is cancelled is closed; one that bounces back or
 * is refunded after it was recorded is flagged for a person to sort out.
 */
export async function syncWisePayments(db: Db, c: WiseConnection, session?: ReturnType<typeof wiseSession>) {
  const open = await db.select().from(vendorPaymentOrders)
    .where(and(eq(vendorPaymentOrders.provider, 'wise'), inArray(vendorPaymentOrders.status, ['scheduled', 'processing', 'paid']),
      sql`coalesce(${vendorPaymentOrders.providerStatus}, '') not in ('bounced_back', 'funds_refunded', 'charged_back')`,
      // A sent transfer can still bounce back for a while; after two weeks it is left alone.
      sql`(coalesce(${vendorPaymentOrders.providerStatus}, '') <> 'outgoing_payment_sent' or ${vendorPaymentOrders.createdAt} > now() - interval '14 days')`))
    .orderBy(asc(vendorPaymentOrders.createdAt)).limit(500)
  const recorded: string[] = []
  const problems: string[] = []
  if (!open.length) return { checked: 0, recorded, problems }
  const { api, paths } = session ?? wiseSession(c)
  for (const order of open) {
    let t: any
    try {
      t = await api('GET', paths.transfer(order.externalId.replace(/^wise:/, '')))
    }
    catch (e: any) {
      problems.push(`Wise transfer ${order.externalId}: ${e?.statusMessage ?? e?.message}`)
      continue
    }
    const status = String(t?.status ?? '')
    const state = wiseTransferState(status)
    try {
      if (state === 'out' && order.status !== 'paid' && !order.billPaymentId) {
        await recordWiseOrder(db, c, order.id, status)
        recorded.push(order.id)
        continue
      }
      const patch: Partial<typeof vendorPaymentOrders.$inferInsert> = { providerStatus: status || null, checkedAt: new Date(), updatedAt: new Date() }
      if (state === 'canceled' && order.status !== 'paid') patch.status = 'canceled'
      if (state === 'failed') {
        patch.problem = `Wise says this transfer was ${status.replace(/_/g, ' ')}. The payment is still recorded on the bill; check Wise, and if the money came back to the balance, remove the payment from the bill.`
        problems.push(patch.problem)
      }
      await db.update(vendorPaymentOrders).set(patch).where(eq(vendorPaymentOrders.id, order.id))
    }
    catch (e: any) {
      const why = `Wise took the money for this transfer (${status}), but it could not be recorded on the bill: ${e?.statusMessage ?? e?.message}`
      problems.push(why)
      await db.update(vendorPaymentOrders).set({ problem: why, providerStatus: status || null, checkedAt: new Date(), updatedAt: new Date() }).where(eq(vendorPaymentOrders.id, order.id))
    }
  }
  return { checked: open.length, recorded, problems }
}
