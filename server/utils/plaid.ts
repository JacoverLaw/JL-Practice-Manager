import { and, asc, eq, inArray, isNull, isNotNull, sql } from 'drizzle-orm'
import { bankAccounts, bankTransactions, integrations, plaidAccounts, plaidItems, plaidTransactions } from '../db/schema'
import { PlaidSettings, RELOGIN_CODES, dayAfter, fromPlaid, pairSameDay, toCents, type PlaidTxn } from '#shared/bankFeed'
import { decryptSecret, encryptSecret } from './crypto'
import { getSetting, putSetting, deleteSetting } from './settings'
import { ledgerFail } from './ledger'
import { applyRules } from './bank'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const fail = ledgerFail

export const PLAID_URLS = {
  production: 'https://production.plaid.com',
  sandbox: 'https://sandbox.plaid.com'
} as const

/** Calls one Plaid endpoint and returns its JSON. Tests pass a stand-in. */
export type PlaidApi = <T = any>(path: string, body?: Record<string, unknown>) => Promise<T>

/** An error Plaid returned, with its code, so callers can tell "sign in again" from the rest. */
export class PlaidError extends Error {
  constructor(public code: string, message: string, public statusCode = 502) {
    super(message)
  }
}

// ── Keys ───────────────────────────────────────────────────────────────────

export async function loadPlaid(db: Db | Tx) {
  const parsed = PlaidSettings.safeParse(await getSetting(db, 'plaid') ?? {})
  const settings = parsed.success ? parsed.data : PlaidSettings.parse({})
  const [row] = await db.select().from(integrations).where(eq(integrations.key, 'plaid')).limit(1)
  const keys = row?.secretsEnc ? JSON.parse(decryptSecret(row.secretsEnc)) as { clientId: string, secret: string } : null
  return { settings, keys, connectedAt: row?.connectedAt ?? null }
}

export async function savePlaid(db: Db | Tx, settings: PlaidSettings, keys: { clientId: string, secret: string } | undefined) {
  await putSetting(db, 'plaid', settings)
  const values: Partial<typeof integrations.$inferInsert> = { updatedAt: new Date() }
  if (keys) Object.assign(values, { secretsEnc: encryptSecret(JSON.stringify(keys)), connectedAt: new Date() })
  await db.insert(integrations).values({ key: 'plaid', ...values })
    .onConflictDoUpdate({ target: integrations.key, set: values })
}

export async function forgetPlaid(db: Db | Tx) {
  await db.delete(plaidItems)
  await db.delete(integrations).where(eq(integrations.key, 'plaid'))
  await deleteSetting(db, 'plaid')
}

/** The real API. JLPM_PLAID_URL points at a stand-in when trying the app out; never set on the Mini. */
export function plaidApi(keys: { clientId: string, secret: string }, environment: PlaidSettings['environment']): PlaidApi {
  const base = process.env.JLPM_PLAID_URL || PLAID_URLS[environment]
  return async (path, body = {}) => {
    let res: Response
    try {
      res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'plaid-version': '2020-09-14' },
        body: JSON.stringify({ client_id: keys.clientId, secret: keys.secret, ...body }),
        signal: AbortSignal.timeout(60_000)
      })
    }
    catch {
      throw new PlaidError('NETWORK', 'Plaid could not be reached. Check the internet connection and try again.')
    }
    const json = await res.json().catch(() => null) as any
    if (!res.ok || json?.error_code) {
      const code = String(json?.error_code ?? `HTTP_${res.status}`)
      if (code === 'INVALID_API_KEYS') throw new PlaidError(code, 'Plaid did not accept the client ID and secret. Check them, and that the secret is for the mode chosen (Sandbox or Real bank data).', 409)
      if (code === 'RATE_LIMIT_EXCEEDED') throw new PlaidError(code, 'Plaid asked us to slow down. Try again in a few minutes.', 503)
      const said = String(json?.display_message || json?.error_message || `status ${res.status}`).slice(0, 300)
      throw new PlaidError(code, `Plaid: ${said} (${code})`)
    }
    return json
  }
}

/** The API from saved keys, or an error saying what is missing. */
export async function savedPlaidApi(db: Db | Tx) {
  const p = await loadPlaid(db)
  if (!p.keys) throw fail(409, 'Plaid is not set up. Add the client ID and secret under Settings, Integrations.')
  return { ...p, api: plaidApi(p.keys, p.settings.environment) }
}

/** Turns a PlaidError into the app's usual error for a screen. */
export function asHttp(e: unknown) {
  if (e instanceof PlaidError) return fail(e.statusCode, e.message)
  return e
}

/** Checks the keys by asking for one institution; Plaid refuses wrong keys. */
export async function checkPlaidKeys(api: PlaidApi) {
  await api('/institutions/get', { count: 1, offset: 0, country_codes: ['US'] })
}

/** Which Plaid mode an access token belongs to; Plaid puts it at the start of the token. */
export function tokenEnvironment(accessToken: string): 'sandbox' | 'production' | 'other' {
  if (accessToken.startsWith('access-sandbox-')) return 'sandbox'
  if (accessToken.startsWith('access-production-')) return 'production'
  return 'other'
}
const itemEnvironment = (item: { accessTokenEnc: string }) => tokenEnvironment(decryptSecret(item.accessTokenEnc))

// ── Connecting a bank ─────────────────────────────────────────────────────

/** A Link token: to connect a bank, or, with an item, to sign in at the bank again. */
export async function linkToken(db: Db | Tx, api: PlaidApi, userId: string, itemRowId?: string) {
  const base = { client_name: 'JL Practice Manager', language: 'en', country_codes: ['US'], user: { client_user_id: userId } }
  if (itemRowId) {
    const [item] = await db.select().from(plaidItems).where(eq(plaidItems.id, itemRowId)).limit(1)
    if (!item) throw fail(404, 'That bank connection no longer exists.')
    const r = await api<{ link_token: string }>('/link/token/create', { ...base, access_token: decryptSecret(item.accessTokenEnc) })
    return r.link_token
  }
  const r = await api<{ link_token: string }>('/link/token/create', { ...base, products: ['transactions'], transactions: { days_requested: 730 } })
  return r.link_token
}

interface PlaidAccount { account_id: string, name: string, official_name?: string | null, mask?: string | null, type?: string | null, subtype?: string | null, balances?: { current?: number | null, available?: number | null } }

/** Saves Plaid's view of the accounts and their balances. New accounts start untied. */
async function saveAccounts(db: Db | Tx, itemRowId: string, accounts: PlaidAccount[]) {
  const now = new Date()
  for (const a of accounts) {
    const values = {
      name: a.official_name || a.name,
      mask: a.mask ?? null,
      type: a.type ?? null,
      subtype: a.subtype ?? null,
      currentCents: toCents(a.balances?.current),
      availableCents: toCents(a.balances?.available),
      balanceAt: now
    }
    await db.insert(plaidAccounts).values({ id: a.account_id, itemId: itemRowId, ...values })
      .onConflictDoUpdate({ target: plaidAccounts.id, set: values })
  }
}

/** Finishes connecting: swaps Link's public token for an access token and records the accounts. */
export async function exchangePublicToken(db: Db, api: PlaidApi, publicToken: string, institutionName: string | null | undefined) {
  const { access_token: accessToken, item_id: itemId } = await api<{ access_token: string, item_id: string }>('/item/public_token/exchange', { public_token: publicToken })
  const { accounts } = await api<{ accounts: PlaidAccount[] }>('/accounts/get', { access_token: accessToken })
  return await db.transaction(async (tx) => {
    const [item] = await tx.insert(plaidItems).values({ itemId, accessTokenEnc: encryptSecret(accessToken), institutionName: institutionName || 'Bank' })
      .onConflictDoUpdate({ target: plaidItems.itemId, set: { accessTokenEnc: encryptSecret(accessToken), status: 'ok', lastError: null } })
      .returning()
    await saveAccounts(tx, item!.id, accounts)
    return item!
  })
}

/** Forgets a connection, telling Plaid first so billing for it stops. Lines already brought in stay. */
export async function removeItem(db: Db, api: PlaidApi | null, itemRowId: string) {
  const [item] = await db.select().from(plaidItems).where(eq(plaidItems.id, itemRowId)).limit(1)
  if (!item) throw fail(404, 'That bank connection no longer exists.')
  let warning: string | null = null
  if (api) {
    try {
      await api('/item/remove', { access_token: decryptSecret(item.accessTokenEnc) })
    }
    catch (e) {
      // Already gone at Plaid, or made in the other mode, is fine; anything else is reported, and the connection is forgotten here anyway.
      if (!(e instanceof PlaidError && ['ITEM_NOT_FOUND', 'INVALID_ACCESS_TOKEN'].includes(e.code))) warning = (e as Error).message
    }
  }
  // A Sandbox connection's lines are Plaid's test data: those not yet dealt with go with it. Real lines always stay.
  let removedLines = 0
  let keptLines = 0
  if (itemEnvironment(item) === 'sandbox') {
    const lines = await db.select({ id: bankTransactions.id, status: bankTransactions.status }).from(bankTransactions)
      .innerJoin(plaidTransactions, eq(plaidTransactions.bankTransactionId, bankTransactions.id))
      .innerJoin(plaidAccounts, eq(plaidAccounts.id, plaidTransactions.plaidAccountId))
      .where(and(eq(plaidAccounts.itemId, item.id), sql`${bankTransactions.fingerprint} like 'plaid:%'`))
    const drop = lines.filter(l => l.status === 'new').map(l => l.id)
    keptLines = lines.length - drop.length
    await db.transaction(async (tx) => {
      await tx.delete(plaidItems).where(eq(plaidItems.id, itemRowId))
      if (drop.length) await tx.delete(bankTransactions).where(inArray(bankTransactions.id, drop))
    })
    removedLines = drop.length
    if (keptLines) warning = `${keptLines} test line${keptLines === 1 ? ' was' : 's were'} already entered or matched on the Bank tab and stay there. Undo ${keptLines === 1 ? 'it' : 'them'} on the Bank tab if ${keptLines === 1 ? 'it was' : 'they were'} only a test.`
  }
  else await db.delete(plaidItems).where(eq(plaidItems.id, itemRowId))
  return { warning, removedLines }
}

/**
 * After switching between Sandbox and real bank data: forgets the connections
 * made in the other mode (telling Plaid with the old keys where they still
 * work), with their untouched test lines.
 */
export async function dropOtherEnvironment(db: Db, oldApi: PlaidApi | null, environment: PlaidSettings['environment']) {
  const items = await db.select().from(plaidItems)
  let removed = 0
  let removedLines = 0
  const warnings: string[] = []
  for (const item of items) {
    if (itemEnvironment(item) === environment) continue
    const r = await removeItem(db, oldApi, item.id)
    removed++
    removedLines += r.removedLines
    if (r.warning) warnings.push(r.warning)
  }
  return { removed, removedLines, warnings }
}

/**
 * Ties an account at the bank to one of ours. When no start day is given, the
 * feed starts the day after the last line already in that account, so it picks
 * up where the files left off.
 */
export async function linkAccount(db: Db, plaidAccountId: string, input: { bankAccountId: string | null, startsOn: string | null }) {
  return await db.transaction(async (tx) => {
    const [acct] = await tx.select().from(plaidAccounts).where(eq(plaidAccounts.id, plaidAccountId)).limit(1)
    if (!acct) throw fail(404, 'That account is no longer connected.')
    let startsOn = input.startsOn
    if (input.bankAccountId) {
      const [ours] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, input.bankAccountId)).limit(1)
      if (!ours) throw fail(400, 'That bank account no longer exists.')
      const [taken] = await tx.select({ id: plaidAccounts.id, name: plaidAccounts.name }).from(plaidAccounts)
        .where(and(eq(plaidAccounts.bankAccountId, input.bankAccountId), sql`${plaidAccounts.id} <> ${plaidAccountId}`)).limit(1)
      if (taken) throw fail(409, `${ours.name} is already fed by "${taken.name}". Untie that one first.`)
      if (!startsOn) {
        const [last] = await tx.select({ d: sql<string | null>`max(${bankTransactions.postedOn})::text` }).from(bankTransactions).where(eq(bankTransactions.bankAccountId, input.bankAccountId))
        startsOn = last?.d ? dayAfter(last.d) : null
      }
    }
    const [after] = await tx.update(plaidAccounts)
      .set({ bankAccountId: input.bankAccountId, startsOn: input.bankAccountId ? startsOn : null })
      .where(eq(plaidAccounts.id, plaidAccountId)).returning()
    if (input.bankAccountId) await applyFeed(tx, input.bankAccountId)
    return { before: { bankAccountId: acct.bankAccountId, startsOn: acct.startsOn }, after: after! }
  })
}

// ── Bringing transactions in ──────────────────────────────────────────────

/**
 * Turns posted feed transactions on tied accounts into bank lines for review.
 * A line already there for the same day and amount that no feed transaction
 * claims (brought in from a file, or from an earlier connection) is used
 * instead of adding a second one.
 */
export async function applyFeed(tx: Db | Tx, bankAccountId?: string) {
  const tied = await tx.select().from(plaidAccounts)
    .where(and(isNotNull(plaidAccounts.bankAccountId), isNotNull(plaidAccounts.startsOn), bankAccountId ? eq(plaidAccounts.bankAccountId, bankAccountId) : undefined))
  let added = 0
  let paired = 0
  for (const acct of tied) {
    const rows = await tx.select().from(plaidTransactions)
      .where(and(
        eq(plaidTransactions.plaidAccountId, acct.id),
        eq(plaidTransactions.pending, false),
        isNull(plaidTransactions.bankTransactionId),
        sql`${plaidTransactions.date} >= ${acct.startsOn}`,
        sql`${plaidTransactions.amountCents} <> 0`))
      .orderBy(asc(plaidTransactions.date), asc(plaidTransactions.id))
    if (!rows.length) continue
    const dates = [...new Set(rows.map(r => r.date))]
    const existing = await tx.select({ id: bankTransactions.id, date: sql<string>`${bankTransactions.postedOn}::text`, amountCents: bankTransactions.amountCents })
      .from(bankTransactions)
      .where(and(
        eq(bankTransactions.bankAccountId, acct.bankAccountId!),
        inArray(bankTransactions.postedOn, dates),
        sql`not exists (select 1 from plaid_transactions p where p.bank_transaction_id = ${bankTransactions.id})`))
      .orderBy(asc(bankTransactions.createdAt))
    const pairs = pairSameDay(rows, existing)
    for (const [i, r] of rows.entries()) {
      let lineId = pairs[i]
      if (lineId) paired++
      else {
        const [line] = await tx.insert(bankTransactions).values({
          bankAccountId: acct.bankAccountId!, postedOn: r.date, description: r.description, amountCents: r.amountCents,
          checkNumber: r.checkNumber, fingerprint: `plaid:${r.id}`
        }).returning({ id: bankTransactions.id })
        lineId = line!.id
        added++
      }
      await tx.update(plaidTransactions).set({ bankTransactionId: lineId }).where(eq(plaidTransactions.id, r.id))
    }
    if (rows.length) await applyRules(tx as Tx, acct.bankAccountId!)
  }
  return { added, paired }
}

/** Applies what Plaid reports as changed. Lines not yet reviewed follow the bank; reviewed ones are left and reported. */
async function applyChanges(tx: Tx, added: PlaidTxn[], modified: PlaidTxn[], removed: { transaction_id: string }[]) {
  const problems: string[] = []
  const known = new Set((await tx.select({ id: plaidAccounts.id }).from(plaidAccounts)).map(a => a.id))
  for (const t of [...added, ...modified]) {
    if (!known.has(t.account_id)) continue
    const row = fromPlaid(t)
    const [before] = await tx.select().from(plaidTransactions).where(eq(plaidTransactions.id, row.id)).limit(1)
    await tx.insert(plaidTransactions).values(row)
      .onConflictDoUpdate({ target: plaidTransactions.id, set: { ...row, updatedAt: new Date() } })
    if (before?.bankTransactionId && (before.date !== row.date || before.amountCents !== row.amountCents || before.description !== row.description)) {
      const [line] = await tx.select().from(bankTransactions).where(eq(bankTransactions.id, before.bankTransactionId)).limit(1)
      if (line?.status === 'new' && line.fingerprint === `plaid:${row.id}` && row.amountCents !== 0) {
        await tx.update(bankTransactions).set({ postedOn: row.date, description: row.description, amountCents: row.amountCents, updatedAt: new Date() }).where(eq(bankTransactions.id, line.id))
      }
      else if (line && line.status !== 'new') problems.push(`The bank changed "${line.description}" on ${line.postedOn} after it was dealt with. Check it on the Bank tab.`)
    }
  }
  for (const { transaction_id: id } of removed) {
    const [before] = await tx.select().from(plaidTransactions).where(eq(plaidTransactions.id, id)).limit(1)
    if (!before) continue
    await tx.delete(plaidTransactions).where(eq(plaidTransactions.id, id))
    if (!before.bankTransactionId) continue
    const [line] = await tx.select().from(bankTransactions).where(eq(bankTransactions.id, before.bankTransactionId)).limit(1)
    if (line?.status === 'new' && line.fingerprint === `plaid:${id}`) await tx.delete(bankTransactions).where(eq(bankTransactions.id, line.id))
    else if (line && line.status !== 'new') problems.push(`The bank withdrew "${line.description}" (${line.postedOn}) after it was dealt with. Check it on the Bank tab.`)
  }
  return problems
}

/**
 * Brings one connection up to date: pages through /transactions/sync from the
 * saved cursor, then applies everything in one go. If the data changes while
 * paging, Plaid says so and the pass starts again from the saved cursor.
 */
export async function syncItem(db: Db, api: PlaidApi, itemRowId: string) {
  const [item] = await db.select().from(plaidItems).where(eq(plaidItems.id, itemRowId)).limit(1)
  if (!item) throw fail(404, 'That bank connection no longer exists.')
  const accessToken = decryptSecret(item.accessTokenEnc)
  let added: PlaidTxn[] = []
  let modified: PlaidTxn[] = []
  let removed: { transaction_id: string }[] = []
  let accounts: PlaidAccount[] = []
  let cursor = item.cursor
  try {
    for (let attempt = 0; ; attempt++) {
      added = []; modified = []; removed = []; cursor = item.cursor
      try {
        for (let page = 0; page < 200; page++) {
          const r = await api<{ added: PlaidTxn[], modified: PlaidTxn[], removed: { transaction_id: string }[], next_cursor: string, has_more: boolean, accounts?: PlaidAccount[] }>('/transactions/sync', {
            access_token: accessToken, count: 500, options: { include_original_description: true }, ...(cursor ? { cursor } : {})
          })
          added.push(...r.added)
          modified.push(...r.modified)
          removed.push(...r.removed)
          if (r.accounts?.length) accounts = r.accounts
          cursor = r.next_cursor
          if (!r.has_more) break
        }
        // Account details come with the sync; ask for them if they did not, so no transaction is dropped for an unknown account.
        if (!accounts.length && added.length) accounts = (await api<{ accounts: PlaidAccount[] }>('/accounts/get', { access_token: accessToken })).accounts
        break
      }
      catch (e) {
        if (e instanceof PlaidError && e.code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' && attempt < 3) continue
        throw e
      }
    }
  }
  catch (e) {
    const relogin = e instanceof PlaidError && RELOGIN_CODES.includes(e.code)
    await db.update(plaidItems).set({ status: relogin ? 'login_required' : 'error', lastError: (e as Error).message.slice(0, 500) }).where(eq(plaidItems.id, itemRowId))
    throw e
  }
  return await db.transaction(async (tx) => {
    if (accounts.length) await saveAccounts(tx, itemRowId, accounts)
    const problems = await applyChanges(tx, added, modified, removed)
    await tx.update(plaidItems).set({ cursor, status: 'ok', lastError: null, lastSyncedAt: new Date() }).where(eq(plaidItems.id, itemRowId))
    const fed = await applyFeed(tx)
    return { institution: item.institutionName, received: added.length + modified.length + removed.length, ...fed, problems }
  })
}

let running: Promise<unknown> | null = null

/** Brings every connection up to date. One run at a time, whether from the timer or the screen. */
export async function runBankFeedSync(db: Db) {
  if (running) await running.catch(() => {})
  const job = (async () => {
    const p = await loadPlaid(db)
    if (!p.keys) return { connected: false, added: 0, paired: 0, problems: [] as string[] }
    const api = plaidApi(p.keys, p.settings.environment)
    const items = await db.select().from(plaidItems)
    let added = 0
    let paired = 0
    const problems: string[] = []
    for (const { id, institutionName: name, accessTokenEnc } of items) {
      const item = { id, name }
      if (itemEnvironment({ accessTokenEnc }) !== p.settings.environment) {
        const msg = `${name} was connected in ${p.settings.environment === 'production' ? 'Sandbox' : 'real-data mode'}. Disconnect it and connect again under Settings, Integrations.`
        await db.update(plaidItems).set({ status: 'wrong_mode', lastError: msg }).where(eq(plaidItems.id, id))
        problems.push(msg)
        continue
      }
      try {
        const r = await syncItem(db, api, item.id)
        added += r.added
        paired += r.paired
        problems.push(...r.problems)
      }
      catch (e) {
        problems.push(e instanceof PlaidError && RELOGIN_CODES.includes(e.code)
          ? `${item.name} needs you to sign in again. Press Reconnect under Settings, Integrations.`
          : `${item.name}: ${(e as Error).message}`)
      }
    }
    return { connected: true, added, paired, problems }
  })()
  running = job
  try {
    return await job
  }
  finally {
    if (running === job) running = null
  }
}

// ── Screens ───────────────────────────────────────────────────────────────

/** The connections and their accounts, for Settings. */
export async function listConnections(db: Db | Tx) {
  const items = await db.select().from(plaidItems).orderBy(asc(plaidItems.createdAt))
  const accounts = await db.select().from(plaidAccounts).orderBy(asc(plaidAccounts.name))
  const pending = await db.select({ id: plaidTransactions.plaidAccountId, n: sql<number>`count(*)::int` }).from(plaidTransactions)
    .where(eq(plaidTransactions.pending, true)).groupBy(plaidTransactions.plaidAccountId)
  return items.map(({ accessTokenEnc, cursor: __, ...i }) => ({
    ...i,
    environment: tokenEnvironment(decryptSecret(accessTokenEnc)),
    accounts: accounts.filter(a => a.itemId === i.id).map(a => ({ ...a, pendingCount: pending.find(p => p.id === a.id)?.n ?? 0 }))
  }))
}

/** For the Bank tab: per bank account, what the bank says now and what is still pending there. */
export async function feedForBank(db: Db | Tx) {
  const tied = await db.select({
    bankAccountId: plaidAccounts.bankAccountId,
    plaidAccountId: plaidAccounts.id,
    currentCents: plaidAccounts.currentCents,
    balanceAt: plaidAccounts.balanceAt,
    startsOn: plaidAccounts.startsOn,
    status: plaidItems.status,
    lastSyncedAt: plaidItems.lastSyncedAt,
    institution: plaidItems.institutionName
  }).from(plaidAccounts).innerJoin(plaidItems, eq(plaidItems.id, plaidAccounts.itemId)).where(isNotNull(plaidAccounts.bankAccountId))
  const pending = tied.length
    ? await db.select({ plaidAccountId: plaidTransactions.plaidAccountId, id: plaidTransactions.id, date: plaidTransactions.date, description: plaidTransactions.description, amountCents: plaidTransactions.amountCents })
      .from(plaidTransactions).where(and(eq(plaidTransactions.pending, true), inArray(plaidTransactions.plaidAccountId, tied.map(t => t.plaidAccountId))))
      .orderBy(asc(plaidTransactions.date))
    : []
  return Object.fromEntries(tied.map(t => [t.bankAccountId!, {
    ...t,
    pending: pending.filter(p => p.plaidAccountId === t.plaidAccountId).map(({ plaidAccountId: _, ...p }) => p)
  }]))
}
