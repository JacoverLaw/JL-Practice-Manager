import { and, eq, inArray, isNotNull, or, gte, sql } from 'drizzle-orm'
import { contacts, integrations, invoices, paymentLinks, payments } from '../db/schema'
import { ConfidoSettings, GOOD_STATUSES, PROBLEM_WORDS, UNDONE_STATUSES } from '#shared/onlinePayments'
import { formatCents } from '#shared/practice'
import { decryptSecret, encryptSecret } from './crypto'
import { getSetting, putSetting, deleteSetting } from './settings'
import { recalcInvoice } from './billing'
import { ledgerFail, lockedThrough, longDate } from './ledger'
import { postPaymentEntry } from './trust'
import { audit } from './audit'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Runs one GraphQL operation against Confido and returns its `data`. Tests pass a stand-in. */
export type ConfidoApi = <T = any>(query: string, variables?: Record<string, unknown>) => Promise<T>

export const CONFIDO_URLS = {
  production: 'https://api.gravity-legal.com/',
  sandbox: 'https://api.sandbox.gravity-legal.com/'
} as const

const fail = ledgerFail

// ── Settings and key ───────────────────────────────────────────────────────

export async function loadConfido(db: Db | Tx) {
  const parsed = ConfidoSettings.safeParse(await getSetting(db, 'confido') ?? {})
  const settings = parsed.success ? parsed.data : ConfidoSettings.parse({})
  const [row] = await db.select().from(integrations).where(eq(integrations.key, 'confido')).limit(1)
  const apiKey = row?.secretsEnc ? (JSON.parse(decryptSecret(row.secretsEnc)) as { apiKey: string }).apiKey : null
  return { settings, apiKey, accountLabel: row?.accountLabel ?? null, connectedAt: row?.connectedAt ?? null }
}

export async function saveConfido(db: Db | Tx, settings: ConfidoSettings, apiKey: string | undefined, label?: string | null) {
  await putSetting(db, 'confido', settings)
  const values: Partial<typeof integrations.$inferInsert> = { updatedAt: new Date() }
  if (apiKey) Object.assign(values, { secretsEnc: encryptSecret(JSON.stringify({ apiKey })), connectedAt: new Date() })
  if (label !== undefined) values.accountLabel = label
  await db.insert(integrations).values({ key: 'confido', ...values })
    .onConflictDoUpdate({ target: integrations.key, set: values })
}

export async function forgetConfido(db: Db | Tx) {
  await db.delete(integrations).where(eq(integrations.key, 'confido'))
  await deleteSetting(db, 'confido')
}

/** Ready to make links: a key and the account payments go into. */
export const confidoReady = (c: Awaited<ReturnType<typeof loadConfido>>) => !!c.apiKey && !!c.settings.operatingBankAccountId

/** The real API, using the saved key. */
export function confidoApi(apiKey: string, environment: ConfidoSettings['environment']): ConfidoApi {
  // A sandbox key used against production (or the other way round) is refused by Confido; the key's prefix says which it is.
  // JLPM_CONFIDO_URL points at a stand-in when trying the app out; never set on the Mini.
  const url = process.env.JLPM_CONFIDO_URL || CONFIDO_URLS[environment]
  return async (query, variables = {}) => {
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(30_000)
      })
    }
    catch {
      throw fail(502, 'Confido could not be reached. Check the internet connection and try again.')
    }
    if (res.status === 429) throw fail(503, 'Confido asked us to slow down. Try again in a minute.')
    if (res.status === 401 || res.status === 403) throw fail(409, 'Confido did not accept the API key. Check it under Settings, Integrations.')
    const body = await res.json().catch(() => null) as { data?: any, errors?: { message?: string }[] } | null
    if (body?.errors?.length) {
      const msg = String(body.errors[0]?.message ?? '').slice(0, 200)
      if (/auth|api key|unauthor|forbidden/i.test(msg)) throw fail(409, 'Confido did not accept the API key. Check it under Settings, Integrations.')
      throw fail(502, `Confido returned an error: ${msg || `status ${res.status}`}`)
    }
    if (!res.ok || !body?.data) throw fail(502, `Confido returned an error (status ${res.status})`)
    return body.data
  }
}

/** The API from saved settings, or an error saying what is missing. */
export async function savedConfidoApi(db: Db | Tx) {
  const c = await loadConfido(db)
  if (!c.apiKey) throw fail(409, 'Confido is not connected. Add the API key under Settings, Integrations.')
  return { ...c, api: confidoApi(c.apiKey, c.settings.environment) }
}

// ── Checking the connection ────────────────────────────────────────────────

export interface ConfidoBankAccount { id: string, nickname: string, category: string, lastFour: string | null, isDefault: boolean }

/** Who the key belongs to and the bank accounts linked at Confido. */
export async function confidoAccount(api: ConfidoApi) {
  const data = await api<{ me: { firm: { id: string, name: string } | null }, bankAccountsList: { bankAccounts: ConfidoBankAccount[] } }>(`
    query { me { firm { id name } } bankAccountsList { bankAccounts { id nickname category lastFour isDefault } } }`)
  return { firmName: data.me.firm?.name ?? null, bankAccounts: data.bankAccountsList.bankAccounts }
}

// ── Clients ────────────────────────────────────────────────────────────────

/** The client's id at Confido, adding them there the first time. Our contact id is kept as Confido's external id. */
export async function confidoClientFor(db: Db, api: ConfidoApi, contactId: string): Promise<string> {
  const [c] = await db.select().from(contacts).where(eq(contacts.id, contactId)).limit(1)
  if (!c) throw fail(404, 'Client not found')
  if (c.confidoClientId) return c.confidoClientId
  const found = await api<{ clientsList: { clients: { id: string }[] } }>(
    `query($ids: [String!]) { clientsList(externalIds: $ids, limit: 1) { clients { id } } }`, { ids: [c.id] })
  let id = found.clientsList.clients[0]?.id
  if (!id) {
    const email = c.email?.split(/[,;\s]+/).find(e => e.includes('@')) || undefined
    const made = await api<{ addClient: { id: string } }>(
      `mutation($input: AddClientInput!) { addClient(input: $input) { id } }`,
      { input: {
        clientName: c.displayName,
        externalId: c.id,
        email,
        ...(c.type === 'person' ? { firstName: c.firstName || undefined, lastName: c.lastName || undefined } : {}),
        phone: c.phone || undefined
      } })
    id = made.addClient.id
  }
  await db.update(contacts).set({ confidoClientId: id }).where(eq(contacts.id, c.id))
  return id
}

// ── Payment links ──────────────────────────────────────────────────────────

const LINK_FIELDS = 'id url status'

/** The open link for an invoice, if there is one. */
export async function openLinkFor(db: Db | Tx, invoiceId: string) {
  const [row] = await db.select().from(paymentLinks).where(and(eq(paymentLinks.invoiceId, invoiceId), eq(paymentLinks.status, 'open'))).limit(1)
  return row ?? null
}

/** What has already come in online through one link. */
async function receivedOnLink(db: Db | Tx, externalId: string) {
  const [r] = await db.select({ cents: sql<number>`coalesce(sum(${payments.amountCents}), 0)::int` }).from(payments)
    .where(eq(payments.reference, linkReference(externalId)))
  return r?.cents ?? 0
}

/** How a payment names the link it came through. */
export const linkReference = (externalId: string) => `Confido link ${externalId}`

/**
 * Makes (or brings up to date) the page where the client pays this invoice's
 * balance. The link asks for the balance due now; a partial payment is allowed.
 */
export async function ensurePaymentLink(db: Db, api: ConfidoApi, settings: ConfidoSettings, invoiceId: string, userId: string | null) {
  if (!settings.operatingBankAccountId) throw fail(409, 'Choose the Confido account that payments go into, under Settings, Integrations.')
  const [inv] = await db.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1)
  if (!inv) throw fail(404, 'Invoice not found')
  if (inv.status === 'draft') throw fail(409, 'Issue the invoice first.')
  if (inv.status === 'void') throw fail(409, 'This invoice is void.')
  const balance = inv.totalCents - inv.paidCents
  if (balance <= 0) throw fail(409, 'This invoice is already paid in full.')

  const existing = await openLinkFor(db, invoiceId)
  if (existing) {
    const want = (await receivedOnLink(db, existing.externalId)) + balance
    if (want === existing.amountCents) return existing
    await api(`mutation($input: PaymentLinkUpdateInput!) { paymentLinkUpdate(input: $input) { paymentLink { ${LINK_FIELDS} } } }`,
      { input: { id: existing.externalId, amounts: [{ amount: want, bankAccountId: settings.operatingBankAccountId }] } })
    const [after] = await db.update(paymentLinks).set({ amountCents: want, updatedAt: new Date() }).where(eq(paymentLinks.id, existing.id)).returning()
    return after!
  }

  const clientId = await confidoClientFor(db, api, inv.clientId)
  const methods = [...(settings.allowAch ? ['ACH'] : []), ...(settings.allowCard ? ['CREDIT', 'DEBIT'] : [])]
  if (!methods.length) throw fail(409, 'Allow card or bank transfer (or both) under Settings, Integrations.')
  const made = await api<{ paymentLinkCreate: { paymentLink: { id: string, url: string } } }>(
    `mutation($input: PaymentLinkCreateInput!) { paymentLinkCreate(input: $input) { paymentLink { ${LINK_FIELDS} } } }`,
    { input: {
      clientId,
      amounts: [{ amount: balance, bankAccountId: settings.operatingBankAccountId }],
      memo: `Invoice ${inv.number ?? ''}`.trim(),
      metadata: { invoiceId: inv.id, invoiceNumber: inv.number ?? '' },
      partialPaymentAllowed: true,
      paymentMethodsAllowed: methods,
      sendReceipts: true,
      surchargeEnabled: settings.passCardFee
    } })
  const link = made.paymentLinkCreate.paymentLink
  const [row] = await db.insert(paymentLinks).values({
    invoiceId, externalId: link.id, url: link.url, amountCents: balance, createdBy: userId
  }).returning()
  return row!
}

/** Takes an open link down, at Confido too, as long as nothing was paid through it. */
export async function cancelPaymentLink(db: Db, api: ConfidoApi, invoiceId: string) {
  const link = await openLinkFor(db, invoiceId)
  if (!link) return null
  const received = await receivedOnLink(db, link.externalId)
  if (!received) {
    await api(`mutation($id: String!) { paymentLinkDelete(id: $id) { id success } }`, { id: link.externalId })
  }
  const [after] = await db.update(paymentLinks).set({ status: received ? 'paid' : 'cancelled', updatedAt: new Date() }).where(eq(paymentLinks.id, link.id)).returning()
  return after!
}

/**
 * Closes the open links of invoices that nothing is owed on any more, such as
 * after the rest was written off. Never fails the caller: a link left open is
 * closed by the next check of online payments anyway.
 */
export async function closeSettledLinks(db: Db, invoiceIds: string[]) {
  const open = invoiceIds.length
    ? await db.select({ invoiceId: paymentLinks.invoiceId }).from(paymentLinks).innerJoin(invoices, eq(invoices.id, paymentLinks.invoiceId))
        .where(and(inArray(paymentLinks.invoiceId, invoiceIds), eq(paymentLinks.status, 'open'), sql`${invoices.totalCents} <= ${invoices.paidCents}`))
    : []
  if (!open.length) return
  try {
    const { api } = await savedConfidoApi(db)
    for (const l of open) await cancelPaymentLink(db, api, l.invoiceId).catch(() => null)
  }
  catch { /* Confido not reachable or not connected: the regular check closes it. */ }
}

/**
 * Makes a link for an email when Confido is set up for that, without ever
 * stopping the email: a problem is returned as words to show instead.
 */
export async function linkForEmail(db: Db, invoiceId: string, userId: string | null): Promise<string | null> {
  const c = await loadConfido(db)
  if (!confidoReady(c) || !c.settings.autoLink) return null
  const [inv] = await db.select({ status: invoices.status, total: invoices.totalCents, paid: invoices.paidCents }).from(invoices).where(eq(invoices.id, invoiceId)).limit(1)
  if (!inv || inv.status !== 'issued' || inv.total <= inv.paid) return null
  try {
    await ensurePaymentLink(db, confidoApi(c.apiKey!, c.settings.environment), c.settings, invoiceId, userId)
    return null
  }
  catch (e) {
    return `No payment link was added: ${(e as { statusMessage?: string }).statusMessage ?? 'Confido could not be reached.'}`
  }
}

// ── Bringing payments in ───────────────────────────────────────────────────

interface ConfidoTxn {
  id: string
  /**
   * What was paid toward the link's own amount. The first card payment with a
   * fee came in at exactly the invoice total with `surchargeAmount` 3% of it,
   * so the fee is on top of this, not part of it. Confido's documentation does
   * not say so outright. Were it part of it, the invoice would show as overpaid
   * by the fee, and be flagged.
   */
  amountProcessed: number
  surchargeAmount: number
  status_v2: string
  paymentMethod: string
  createdOn: string
  depositId: string | null
  payerName: string | null
  paymentLink: { id: string } | null
}

/** The day after a date, both YYYY-MM-DD. */
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
/** A Confido time as a date in the firm's time zone. */
const firmDate = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(iso))

export interface SyncResult { checked: number, recorded: { invoiceNumber: string | null, amountCents: number }[], problems: string[] }

/**
 * Asks Confido for payments on our links and records each new one on its
 * invoice, in the books, once. Afterwards each open link is brought in line
 * with what is still owed, and closed when nothing is.
 * Payments later returned or refunded are flagged on the link, not undone:
 * a person decides, since the deposit may already be matched at the bank.
 */
export async function syncOnlinePayments(db: Db, api: ConfidoApi, settings: ConfidoSettings, userId: string | null = null): Promise<SyncResult> {
  const since = new Date(Date.now() - 120 * 86_400_000)
  // Paid links stay watched for four months: an ACH return or a chargeback can come weeks later.
  const links = await db.select().from(paymentLinks).where(or(eq(paymentLinks.status, 'open'), and(eq(paymentLinks.status, 'paid'), gte(paymentLinks.updatedAt, since))))
  const result: SyncResult = { checked: links.length, recorded: [], problems: [] }
  if (!links.length) return result
  const byExternal = new Map(links.map(l => [l.externalId, l]))

  const txns: ConfidoTxn[] = []
  for (let offset = 0; ; offset += 500) {
    const page = await api<{ transactionsList: { transactions: ConfidoTxn[], total: number } }>(`
      query($links: [String!], $offset: Int) {
        transactionsList(paymentLinkIds: $links, types: [achPayment, ccPayment], limit: 500, offset: $offset, orderBy: ["createdOn"], orderDir: [ASC]) {
          total
          transactions { id amountProcessed surchargeAmount status_v2 paymentMethod createdOn depositId payerName paymentLink { id } }
        }
      }`, { links: [...byExternal.keys()], offset })
    txns.push(...page.transactionsList.transactions)
    if (offset + 500 >= page.transactionsList.total || !page.transactionsList.transactions.length) break
  }

  const known = txns.length
    ? new Map((await db.select({ id: payments.id, txn: payments.onlineTransactionId, depositId: payments.onlineDepositId, invoiceId: payments.invoiceId, amountCents: payments.amountCents })
        .from(payments).where(inArray(payments.onlineTransactionId, txns.map(t => t.id)))).map(p => [p.txn!, p]))
    : new Map()

  const failedLinks = new Set<string>()
  for (const t of txns) {
    const link = t.paymentLink ? byExternal.get(t.paymentLink.id) : undefined
    if (!link) continue
    const mine = known.get(t.id)
    if (mine) {
      if (t.depositId && t.depositId !== mine.depositId) await db.update(payments).set({ onlineDepositId: t.depositId }).where(eq(payments.id, mine.id))
      if ((UNDONE_STATUSES as readonly string[]).includes(t.status_v2)) {
        const note = `The ${formatCents(mine.amountCents)} online payment of ${firmDate(t.createdOn)} was ${PROBLEM_WORDS[t.status_v2]} at Confido (${t.id}). Check the bank, then remove the payment from this invoice if the money is gone.`
        if (!link.problem?.includes(t.id)) {
          await db.update(paymentLinks).set({ problem: [link.problem, note].filter(Boolean).join('\n'), updatedAt: new Date() }).where(eq(paymentLinks.id, link.id))
          link.problem = [link.problem, note].filter(Boolean).join('\n')
          result.problems.push(note)
        }
      }
      continue
    }
    if (!(GOOD_STATUSES as readonly string[]).includes(t.status_v2)) continue

    const surcharge = Math.max(0, t.surchargeAmount ?? 0)
    const applied = t.amountProcessed
    if (applied <= 0) continue
    const record = () => db.transaction(async (tx) => {
      // Locked so two checks running at once cannot both record it.
      const [inv] = await tx.select().from(invoices).where(eq(invoices.id, link.invoiceId)).for('update').limit(1)
      const [again] = await tx.select({ id: payments.id }).from(payments).where(eq(payments.onlineTransactionId, t.id)).limit(1)
      if (!inv || again) return null
      const paidOn = firmDate(t.createdOn)
      // Paid in a period closed since: it goes in on the first day still open, as any late payment does.
      const lock = await lockedThrough(tx)
      const late = lock != null && paidOn <= lock
      const date = late ? nextDay(lock) : paidOn
      const journalEntryId = await postPaymentEntry(tx, {
        invoiceId: inv.id, date, amountCents: applied,
        label: `invoice ${inv.number ?? ''} (online)`.trim(), matterId: inv.matterId, clientId: inv.clientId
      }, userId)
      await tx.insert(payments).values({
        invoiceId: inv.id,
        receivedOn: date,
        amountCents: applied,
        method: t.paymentMethod === 'ACH' ? 'ach' : 'card',
        reference: linkReference(link.externalId),
        notes: [`Paid online${t.payerName ? ` by ${t.payerName}` : ''}`, surcharge ? `client also paid a ${formatCents(surcharge)} card fee` : '', late ? `paid ${longDate(paidOn)}, when the books were already closed` : ''].filter(Boolean).join('; '),
        onlineTransactionId: t.id,
        onlineDepositId: t.depositId,
        journalEntryId,
        createdBy: userId
      })
      const after = await recalcInvoice(tx, inv.id)
      await audit(null, { action: 'payment.recorded_online', entity: 'invoice', entityId: inv.id, actor: userId ? undefined : 'confido', userId, after: { amountCents: applied, surchargeCents: surcharge, confidoTransaction: t.id, method: t.paymentMethod } }, tx)
      const notes: string[] = []
      if (late) notes.push(`The ${formatCents(applied)} online payment of ${longDate(paidOn)} came in after the books were closed through ${longDate(lock)}, so it is entered on ${longDate(date)}. If it belongs in the closed period for tax, tell your accountant.`)
      if (after.paidCents > after.totalCents || after.status === 'void') {
        notes.push(after.status === 'void'
          ? `A ${formatCents(applied)} online payment came in on this invoice after it was voided. Refund it at Confido or apply it to another invoice.`
          : `This invoice is overpaid by ${formatCents(after.paidCents - after.totalCents)} after an online payment. Refund it at Confido or apply it to another invoice.`)
      }
      const problem = [link.problem, ...notes].filter(Boolean).join('\n') || null
      if (notes.length) await tx.update(paymentLinks).set({ problem }).where(eq(paymentLinks.id, link.id))
      return { invoiceNumber: inv.number, amountCents: applied, notes, problem }
    })
    try {
      const done = await record()
      if (!done) continue
      result.recorded.push({ invoiceNumber: done.invoiceNumber, amountCents: done.amountCents })
      result.problems.push(...done.notes)
      link.problem = done.problem
    }
    catch (e) {
      // One payment that cannot be saved must not hold up the others. It is tried again at the next check.
      failedLinks.add(link.id)
      const [inv] = await db.select({ number: invoices.number }).from(invoices).where(eq(invoices.id, link.invoiceId)).limit(1)
      console.error('[confido] a payment could not be recorded', t.id, (e as { cause?: Error }).cause?.message ?? (e as Error).message)
      result.problems.push(`Invoice ${inv?.number ?? ''}: the ${formatCents(applied)} online payment of ${longDate(firmDate(t.createdOn))} could not be recorded (${t.id}). ${(e as { statusMessage?: string }).statusMessage ?? 'It will be tried again at the next check.'}`)
    }
  }

  // Bring each open link in line with its invoice, except where money came in that is not recorded yet.
  for (const link of links.filter(l => l.status === 'open' && !failedLinks.has(l.id))) {
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, link.invoiceId)).limit(1)
    if (!inv) continue
    const balance = inv.totalCents - inv.paidCents
    try {
      if (inv.status === 'void' || balance <= 0) await cancelPaymentLink(db, api, inv.id)
      else await ensurePaymentLink(db, api, settings, inv.id, userId)
    }
    catch (e) {
      result.problems.push(`Invoice ${inv.number ?? ''}: ${(e as { statusMessage?: string }).statusMessage ?? 'the payment link could not be updated.'}`)
    }
  }
  await db.update(paymentLinks).set({ checkedAt: new Date() }).where(inArray(paymentLinks.id, links.map(l => l.id)))
  return result
}

/** Problems flagged on an invoice's links that nobody has cleared. */
export async function linkProblems(db: Db | Tx, invoiceId: string) {
  return (await db.select({ id: paymentLinks.id, problem: paymentLinks.problem }).from(paymentLinks)
    .where(and(eq(paymentLinks.invoiceId, invoiceId), isNotNull(paymentLinks.problem))))
}
