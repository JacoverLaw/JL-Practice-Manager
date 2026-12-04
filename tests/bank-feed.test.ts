/** The bank feed: Plaid transactions coming onto the Bank tab, against a real Postgres database and a stand-in Plaid. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bankTransactions, plaidItems, plaidTransactions, users } from '../server/db/schema'
import { importBankFile, listBankAccounts } from '../server/utils/bank'
import { PlaidError, applyFeed, dropOtherEnvironment, exchangePublicToken, feedForBank, linkAccount, listConnections, plaidApi, removeItem, syncItem, tokenEnvironment, type PlaidApi } from '../server/utils/plaid'
import { dayAfter, fromPlaid, pairSameDay, type PlaidTxn } from '../shared/bankFeed'

describe('reading Plaid transactions', () => {
  it('turns Plaid\'s sign around and prefers the bank\'s own wording', () => {
    expect(fromPlaid({ transaction_id: 't', account_id: 'a', amount: 23.99, date: '2026-11-05', name: 'Adobe', original_description: 'ADOBE  *ACROBAT 408-536-6000 CA', pending: false }))
      .toEqual({ id: 't', plaidAccountId: 'a', date: '2026-11-05', description: 'ADOBE *ACROBAT 408-536-6000 CA', amountCents: -2399, pending: false, checkNumber: null })
    expect(fromPlaid({ transaction_id: 't', account_id: 'a', amount: -1500, date: '2026-11-04', name: 'Deposit', pending: true }).amountCents).toBe(150000)
    expect(fromPlaid({ transaction_id: 't', account_id: 'a', amount: 0.1 + 0.2, date: '2026-11-04', pending: false }).description).toBe('Bank transaction')
  })
  it('pairs lines for the same day and amount one for one', () => {
    const existing = [{ id: 'x', date: '2026-11-05', amountCents: -2399 }, { id: 'y', date: '2026-11-05', amountCents: -2399 }, { id: 'z', date: '2026-11-06', amountCents: -100 }]
    expect(pairSameDay([
      { date: '2026-11-05', amountCents: -2399 },
      { date: '2026-11-05', amountCents: -2399 },
      { date: '2026-11-05', amountCents: -2399 },
      { date: '2026-11-06', amountCents: 100 }
    ], existing)).toEqual(['x', 'y', null, null])
  })
  it('tells a Sandbox token from a real one', () => {
    expect(tokenEnvironment('access-sandbox-1a2b')).toBe('sandbox')
    expect(tokenEnvironment('access-production-1a2b')).toBe('production')
    expect(tokenEnvironment('access-development-1a2b')).toBe('other')
  })
  it('works out the day after', () => {
    expect(dayAfter('2026-12-31')).toBe('2027-01-01')
    expect(dayAfter('2028-02-28')).toBe('2028-02-29')
  })
})

describe('talking to Plaid', () => {
  it('sends the keys and explains Plaid\'s errors', async () => {
    const seen: any[] = []
    const server = createServer((req, res) => {
      let raw = ''
      req.on('data', c => raw += c)
      req.on('end', () => {
        const body = JSON.parse(raw)
        seen.push({ path: req.url, body })
        res.writeHead(body.secret === 'good' ? 200 : 400, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body.secret === 'good' ? { institutions: [] } : { error_type: 'INVALID_INPUT', error_code: 'INVALID_API_KEYS', error_message: 'invalid client_id or secret provided' }))
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    process.env.JLPM_PLAID_URL = `http://127.0.0.1:${(server.address() as any).port}`
    try {
      await plaidApi({ clientId: 'cid', secret: 'good' }, 'sandbox')('/institutions/get', { count: 1 })
      expect(seen[0]).toEqual({ path: '/institutions/get', body: { client_id: 'cid', secret: 'good', count: 1 } })
      const err = await plaidApi({ clientId: 'cid', secret: 'bad' }, 'sandbox')('/institutions/get').catch(e => e)
      expect(err).toBeInstanceOf(PlaidError)
      expect(err.code).toBe('INVALID_API_KEYS')
      expect(err.message).toMatch(/did not accept the client ID and secret/)
    }
    finally {
      delete process.env.JLPM_PLAID_URL
      server.close()
    }
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

const CHECKING = `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #
DEBIT,11/03/2026,"USPTO TRADEMARK FEE 571-272-1000 VA",-350.00,ACH_DEBIT,9650.00,,
CHECK,11/06/2026,"CHECK 1042",-800.00,CHECK_PAID,8850.00,1042,
DEBIT,11/09/2026,"ADOBE *ACROBAT 408-536-6000 CA",-23.99,DEBIT_CARD,8826.01,,
`

/** A stand-in Plaid: each sync hands out the next prepared page of changes. */
function fakePlaid() {
  const state = {
    pages: [] as { added?: PlaidTxn[], modified?: PlaidTxn[], removed?: { transaction_id: string }[] }[],
    calls: [] as { path: string, body: any }[],
    fail: null as PlaidError | null,
    item: 'item-1',
    balance: 8781.89
  }
  const accounts = () => [
    { account_id: 'chk', name: 'Business Complete Checking', mask: '0148', type: 'depository', subtype: 'checking', balances: { current: state.balance, available: state.balance } },
    { account_id: 'iolta', name: 'IOLTA', mask: '2196', type: 'depository', subtype: 'checking', balances: { current: 5000, available: 5000 } }
  ]
  const api: PlaidApi = async (path, body = {}) => {
    state.calls.push({ path, body })
    if (state.fail) throw state.fail
    if (path === '/item/public_token/exchange') return { access_token: `access-${state.item}`, item_id: state.item } as any
    if (path === '/accounts/get') return { accounts: accounts() } as any
    if (path === '/item/remove') return {} as any
    if (path === '/transactions/sync') {
      const page = state.pages.shift() ?? {}
      return { added: page.added ?? [], modified: page.modified ?? [], removed: page.removed ?? [], next_cursor: `c${state.calls.length}`, has_more: false, accounts: accounts() } as any
    }
    throw new Error(`unexpected ${path}`)
  }
  return { state, api }
}
const txn = (id: string, date: string, amount: number, description: string, extra: Partial<PlaidTxn> = {}): PlaidTxn =>
  ({ transaction_id: id, account_id: 'chk', amount, date, name: description, original_description: description, pending: false, ...extra })

suite('the bank feed', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let checking: string
  let itemId: string
  const plaid = fakePlaid()
  const lines = () => db.select().from(bankTransactions).where(eq(bankTransactions.bankAccountId, checking)).orderBy(bankTransactions.postedOn, bankTransactions.createdAt)
  const bring = (text: string) => db.transaction(tx => importBankFile(tx, checking, { fileName: 'activity.csv', text, flip: false, preview: false }, userId))

  beforeAll(async () => {
    process.env.NUXT_SECRETS_KEY ||= randomBytes(32).toString('base64')
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    checking = (await db.select().from(bankAccounts)).find(b => b.kind === 'checking')!.id
    await bring(CHECKING)
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('connects a bank, keeping the access token encrypted and the accounts untied', async () => {
    const item = await exchangePublicToken(db, plaid.api, 'public-sandbox-1', 'Chase')
    itemId = item.id
    expect(item.accessTokenEnc).not.toContain('access-item-1')
    const [c] = await listConnections(db)
    expect(c).toMatchObject({ institutionName: 'Chase', status: 'ok' })
    expect(c).not.toHaveProperty('accessTokenEnc')
    expect(c!.accounts.map(a => [a.name, a.mask, a.bankAccountId, a.currentCents])).toEqual([['Business Complete Checking', '0148', null, 878189], ['IOLTA', '2196', null, 500000]])
  })

  it('keeps what Plaid sends but adds nothing to the Bank tab until an account is tied', async () => {
    plaid.state.pages.push({ added: [
      txn('p-check', '2026-11-06', 800, 'CHECK 1042', { check_number: '1042' }),
      txn('p-comcast', '2026-11-10', 45.10, 'COMCAST BUSINESS 8771234567 PA'),
      txn('p-deposit', '2026-11-10', -1500, 'REMOTE ONLINE DEPOSIT # 1'),
      txn('p-pending', '2026-11-11', 12, 'WESTLAW', { pending: true })
    ] })
    const r = await syncItem(db, plaid.api, itemId)
    expect(r).toMatchObject({ received: 4, added: 0, paired: 0, problems: [] })
    const sent = plaid.state.calls.find(c => c.path === '/transactions/sync')!.body
    expect(sent).toMatchObject({ access_token: 'access-item-1', options: { include_original_description: true } })
    expect(sent.cursor).toBeUndefined()
    expect(await db.$count(plaidTransactions)).toBe(4)
    expect(await lines()).toHaveLength(3)
  })

  it('once tied, starts the day after the last line from the files', async () => {
    const r = await linkAccount(db, 'chk', { bankAccountId: checking, startsOn: null })
    expect(r.after.startsOn).toBe('2026-11-10')
    const all = await lines()
    expect(all.map(l => [l.postedOn, l.amountCents, l.fingerprint.startsWith('plaid:')])).toEqual([
      ['2026-11-03', -35000, false], ['2026-11-06', -80000, false], ['2026-11-09', -2399, false],
      ['2026-11-10', -4510, true], ['2026-11-10', 150000, true]
    ])
    // The pending charge is shown, never a line to enter.
    const feed = await feedForBank(db)
    expect(feed[checking]!.pending.map(p => [p.description, p.amountCents])).toEqual([['WESTLAW', -1200]])
    expect(feed[checking]!.currentCents).toBe(878189)
    expect((await listBankAccounts(db)).find(a => a.id === checking)!.toReview).toBe(5)
  })

  it('does not add a second line for one already brought in from a file', async () => {
    await linkAccount(db, 'chk', { bankAccountId: checking, startsOn: '2026-11-01' })
    expect(await lines()).toHaveLength(5)
    const [p] = await db.select().from(plaidTransactions).where(eq(plaidTransactions.id, 'p-check'))
    const fileLine = (await lines()).find(l => l.description === 'CHECK 1042')!
    expect(p!.bankTransactionId).toBe(fileLine.id)
    // Nothing more to do on a second pass.
    expect(await db.transaction(tx => applyFeed(tx))).toEqual({ added: 0, paired: 0 })
  })

  it('refuses to feed one of our accounts from two accounts at the bank', async () => {
    await expect(linkAccount(db, 'iolta', { bankAccountId: checking, startsOn: null })).rejects.toThrow(/already fed/)
  })

  it('follows the bank when a pending charge posts and a description changes, from the saved cursor', async () => {
    plaid.state.pages.push({
      added: [txn('p-posted', '2026-11-12', 12, 'WESTLAW SUBSCRIPTION', { pending_transaction_id: 'p-pending' } as any)],
      modified: [txn('p-comcast', '2026-11-10', 45.10, 'COMCAST BUSINESS 877-123-4567 PA')],
      removed: [{ transaction_id: 'p-pending' }]
    })
    const r = await syncItem(db, plaid.api, itemId)
    expect(r).toMatchObject({ added: 1, problems: [] })
    expect(plaid.state.calls.filter(c => c.path === '/transactions/sync').at(-1)!.body.cursor).toMatch(/^c\d+$/)
    const all = await lines()
    expect(all).toHaveLength(6)
    expect(all.find(l => l.amountCents === -4510)!.description).toBe('COMCAST BUSINESS 877-123-4567 PA')
    expect((await feedForBank(db))[checking]!.pending).toEqual([])
  })

  it('skips file lines the feed already brought in', async () => {
    const r = await bring(`Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #
DEBIT,11/10/2026,"COMCAST BUSINESS 8771234567 PA",-45.10,ACH_DEBIT,0,,
DEBIT,11/12/2026,"WESTLAW SUBSCRIPTION",-12.00,DEBIT_CARD,0,,
DEBIT,11/13/2026,"FEDEX 7788",-31.40,DEBIT_CARD,0,,
`)
    expect(r).toMatchObject({ rowsRead: 3, added: 1, duplicates: 2, fromFeed: 2 })
    expect(await lines()).toHaveLength(7)
  })

  it('drops a line the bank withdraws if it was not yet dealt with, and reports one that was', async () => {
    const deposit = (await lines()).find(l => l.amountCents === 150000)!
    await db.update(bankTransactions).set({ status: 'ignored' }).where(eq(bankTransactions.id, deposit.id))
    plaid.state.pages.push({ removed: [{ transaction_id: 'p-posted' }, { transaction_id: 'p-deposit' }] })
    const r = await syncItem(db, plaid.api, itemId)
    expect(r.problems).toHaveLength(1)
    expect(r.problems[0]).toMatch(/withdrew "REMOTE ONLINE DEPOSIT # 1"/)
    const all = await lines()
    expect(all).toHaveLength(6)
    expect(all.some(l => l.description === 'WESTLAW SUBSCRIPTION')).toBe(false)
  })

  it('marks the connection when the bank wants a new sign-in, and recovers after', async () => {
    plaid.state.fail = new PlaidError('ITEM_LOGIN_REQUIRED', 'Plaid: the login details of this item have changed (ITEM_LOGIN_REQUIRED)')
    await expect(syncItem(db, plaid.api, itemId)).rejects.toThrow(/ITEM_LOGIN_REQUIRED/)
    expect((await db.select().from(plaidItems))[0]).toMatchObject({ status: 'login_required' })
    expect((await feedForBank(db))[checking]!.status).toBe('login_required')
    plaid.state.fail = null
    await syncItem(db, plaid.api, itemId)
    expect((await db.select().from(plaidItems))[0]).toMatchObject({ status: 'ok', lastError: null })
  })

  it('after disconnecting and connecting again, does not bring the same lines in twice', async () => {
    await removeItem(db, plaid.api, itemId)
    expect(plaid.state.calls.at(-1)).toMatchObject({ path: '/item/remove', body: { access_token: 'access-item-1' } })
    expect(await db.$count(plaidTransactions)).toBe(0)
    const before = await lines()
    plaid.state.item = 'item-2'
    const item = await exchangePublicToken(db, plaid.api, 'public-sandbox-2', 'Chase')
    plaid.state.pages.push({ added: [
      txn('q-comcast', '2026-11-10', 45.10, 'COMCAST BUSINESS 877-123-4567 PA'),
      txn('q-fedex', '2026-11-13', 31.40, 'FEDEX 7788'),
      txn('q-new', '2026-11-16', 99, 'CLOUDFLARE')
    ] })
    await syncItem(db, plaid.api, item.id)
    await linkAccount(db, 'chk', { bankAccountId: checking, startsOn: '2026-11-01' })
    const after = await lines()
    expect(after).toHaveLength(before.length + 1)
    expect(after.at(-1)!.description).toBe('CLOUDFLARE')
  })

  it('when switching to real data, drops the Sandbox connection and its untouched test lines only', async () => {
    for (const i of await db.select().from(plaidItems)) await removeItem(db, null, i.id)
    plaid.state.item = 'sandbox-abc'
    const item = await exchangePublicToken(db, plaid.api, 'public-sandbox-3', 'Chase')
    expect((await listConnections(db))[0]!.environment).toBe('sandbox')
    plaid.state.pages.push({ added: [
      txn('s-1', '2026-11-20', 10, 'SANDBOX TEST ONE'),
      txn('s-2', '2026-11-21', 20, 'SANDBOX TEST TWO')
    ] })
    await syncItem(db, plaid.api, item.id)
    await linkAccount(db, 'chk', { bankAccountId: checking, startsOn: '2026-11-20' })
    const two = (await lines()).filter(l => l.description.startsWith('SANDBOX'))
    expect(two).toHaveLength(2)
    await db.update(bankTransactions).set({ status: 'ignored' }).where(eq(bankTransactions.id, two[1]!.id))
    const before = (await lines()).length

    // Connections in the mode being switched to are kept.
    expect(await dropOtherEnvironment(db, null, 'sandbox')).toEqual({ removed: 0, removedLines: 0, warnings: [] })
    const r = await dropOtherEnvironment(db, plaid.api, 'production')
    expect(r).toMatchObject({ removed: 1, removedLines: 1 })
    expect(r.warnings[0]).toMatch(/1 test line was already entered or matched/)
    expect(await db.$count(plaidItems)).toBe(0)
    const after = await lines()
    expect(after).toHaveLength(before - 1)
    expect(after.some(l => l.description === 'SANDBOX TEST TWO')).toBe(true)
  })
})
