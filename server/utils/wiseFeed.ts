import { and, eq, inArray, like } from 'drizzle-orm'
import { z } from 'zod'
import { bankAccounts, bankMatches, bankTransactions, billPayments, journalLines, ledgerAccounts, vendorPaymentOrders } from '../db/schema'
import { formatCents } from '#shared/practice'
import { applyRules, matchToBooks, unmatchedBookLines } from './bank'
import { firmToday, lockedThrough, postEntry } from './ledger'
import { getSetting, putSetting } from './settings'
import { loadWise, wiseReady, wiseSession, type WiseApi, type WiseConnection } from './wise'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * The Wise balance as a bank feed. Wise's statement for the USD balance comes
 * in as bank lines on the "Wise USD balance" account, the way Plaid brings in
 * Chase. A line for a payment made here, or for a top-up already filed from
 * the Chase side, is matched to what the books already hold; anything else
 * (a payment made in Wise itself, a refund, a fee) waits on the Bank tab.
 */

export const WiseFeedState = z.object({
  /** Wise activity from this day on comes in. Set to the day Wise was connected. */
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  lastSyncedAt: z.string().nullable().default(null),
  balanceCents: z.number().int().nullable().default(null),
  problem: z.string().nullable().default(null)
})
export type WiseFeedState = z.infer<typeof WiseFeedState>

export async function loadWiseFeed(db: Db | Tx): Promise<WiseFeedState> {
  const parsed = WiseFeedState.safeParse(await getSetting(db, 'wise_feed') ?? {})
  return parsed.success ? parsed.data : WiseFeedState.parse({})
}
export async function saveWiseFeed(db: Db | Tx, patch: Partial<WiseFeedState>) {
  const next = { ...await loadWiseFeed(db), ...patch }
  await putSetting(db, 'wise_feed', next)
  return next
}

export const statementPath = (style: 'dated' | 'legacy', profileId: string, balanceId: string, from: string, to: string) =>
  `${style === 'dated' ? '/2026Q4' : '/v1'}/profiles/${profileId}/balance-statements/${balanceId}/statement.json?currency=USD`
  + `&intervalStart=${encodeURIComponent(from)}&intervalEnd=${encodeURIComponent(to)}&type=COMPACT`

export interface WiseStatementLine { ref: string, postedOn: string, description: string, amountCents: number, kind: string }

const firmDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(iso))

/** Wise's statement rows as bank lines. Wise signs the amount: negative for money out, fees included. */
export function readStatement(body: any): { lines: WiseStatementLine[], endCents: number | null } {
  const rows: any[] = Array.isArray(body?.transactions) ? body.transactions : []
  const lines = rows.map((t) => {
    const raw = Number(t?.amount?.value ?? 0)
    const signed = t?.type === 'DEBIT' ? -Math.abs(raw) : t?.type === 'CREDIT' ? Math.abs(raw) : raw
    const d = t?.details ?? {}
    const who = d.recipient?.name ?? d.senderName ?? d.merchant?.name ?? null
    const description = String(d.description || [d.type, who].filter(Boolean).join(' ') || t?.referenceNumber || 'Wise').replace(/\s+/g, ' ').trim().slice(0, 300)
    return { ref: String(t?.referenceNumber ?? ''), postedOn: firmDay(String(t?.date)), description, amountCents: Math.round(signed * 100), kind: String(d.type ?? '') }
  }).filter(l => l.ref && l.amountCents !== 0 && /^\d{4}-/.test(l.postedOn))
  const end = body?.endOfStatementBalance?.value
  return { lines, endCents: end == null ? null : Math.round(Number(end) * 100) }
}

/**
 * The most Wise may keep from a top-up for it still to count as that top-up,
 * the rest being Wise's fee: 1% of what was sent, at least $1 and at most $10.
 * Wise kept about 0.17% on the ACH top-ups pulled from Chase in December 2026.
 */
export const topUpFeeAllowedCents = (sentCents: number) => Math.min(1000, Math.max(100, Math.floor(sentCents / 100)))

/**
 * A deposit a little short of the one top-up sent from Chase within a week:
 * Wise kept a fee. The fee is booked to 6050 from the Wise balance on the
 * deposit's day, and the deposit is matched to the top-up and the fee
 * together. Undo on the Bank tab reverses the fee entry and frees the top-up.
 */
async function matchShortTopUp(tx: Tx, lineId: string, line: WiseStatementLine, ledgerAccountId: string, open: Awaited<ReturnType<typeof unmatchedBookLines>>) {
  const got = line.amountCents
  const short = open.filter(l => l.in && l.amountCents > got && l.amountCents - got <= topUpFeeAllowedCents(l.amountCents) && days(l.date, line.postedOn) <= 7)
  if (short.length !== 1) return false
  const topUp = short[0]!
  const lock = await lockedThrough(tx)
  if (lock && line.postedOn <= lock) return false
  const [fees] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.code, '6050'), eq(ledgerAccounts.archived, false))).limit(1)
  if (!fees) return false
  const feeCents = topUp.amountCents - got
  const entryId = await postEntry(tx, {
    date: line.postedOn,
    memo: `Wise fee kept on a top-up: ${formatCents(topUp.amountCents)} sent, ${formatCents(got)} added`,
    source: 'bank',
    userId: null,
    lines: [{ account: { id: fees.id }, debitCents: feeCents }, { account: { id: ledgerAccountId }, creditCents: feeCents }]
  })
  const [feeLine] = await tx.select({ id: journalLines.id }).from(journalLines)
    .where(and(eq(journalLines.entryId, entryId), eq(journalLines.accountId, ledgerAccountId))).limit(1)
  await tx.insert(bankMatches).values([topUp.lineId, feeLine!.id].map(journalLineId => ({ bankTransactionId: lineId, journalLineId })))
  await tx.update(bankTransactions).set({ status: 'matched', journalEntryId: entryId, updatedAt: new Date() }).where(eq(bankTransactions.id, lineId))
  return true
}

const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000

/**
 * Matches a new Wise line to the books where there is no doubt: a transfer
 * paid here by its Wise transfer number, and a deposit by its being the only
 * unmatched top-up of that amount within a week (or, failing that, the only
 * one a little larger, Wise having kept a fee). Returns whether it matched.
 */
async function autoMatch(tx: Tx, lineId: string, line: WiseStatementLine, ledgerAccountId: string) {
  const open = await unmatchedBookLines(tx, ledgerAccountId)
  const total = Math.abs(line.amountCents)
  const transfer = /^TRANSFER-(\d+)$/.exec(line.ref)
  if (transfer) {
    // A transfer that paid several bills has a payment, and an entry, for each.
    const entries = new Set((await tx.select({ entryId: billPayments.journalEntryId }).from(vendorPaymentOrders)
      .innerJoin(billPayments, eq(billPayments.id, vendorPaymentOrders.billPaymentId))
      .where(eq(vendorPaymentOrders.externalId, `wise:${transfer[1]}`))).map(o => o.entryId))
    if (!entries.size) return false
    const mine = open.filter(l => entries.has(l.entryId) && !l.in)
    if (!mine.length || mine.reduce((n, l) => n + l.amountCents, 0) !== total) return false
    await matchToBooks(tx, lineId, mine.map(l => l.lineId))
    return true
  }
  if (line.amountCents > 0) {
    const fits = open.filter(l => l.in && l.amountCents === total && days(l.date, line.postedOn) <= 7)
    if (!fits.length) return await matchShortTopUp(tx, lineId, line, ledgerAccountId, open)
    if (fits.length !== 1) return false
    await matchToBooks(tx, lineId, [fits[0]!.lineId])
    return true
  }
  return false
}

/** Adds the statement's new lines to the Wise account and matches what it can. Lines already there are left alone. */
export async function applyWiseStatement(db: Db, bankAccountId: string, lines: WiseStatementLine[]) {
  return await db.transaction(async (tx) => {
    const [account] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, bankAccountId)).limit(1)
    if (!account) return { added: 0, matched: 0 }
    const prints = lines.map(l => `wise:${l.ref}`)
    const known = new Set(prints.length
      ? (await tx.select({ f: bankTransactions.fingerprint }).from(bankTransactions)
          .where(and(eq(bankTransactions.bankAccountId, bankAccountId), inArray(bankTransactions.fingerprint, prints)))).map(r => r.f)
      : [])
    let added = 0
    let matched = 0
    for (const l of [...lines].sort((a, b) => a.postedOn.localeCompare(b.postedOn))) {
      if (known.has(`wise:${l.ref}`)) continue
      known.add(`wise:${l.ref}`)
      const [row] = await tx.insert(bankTransactions).values({
        bankAccountId, postedOn: l.postedOn, description: l.description, amountCents: l.amountCents, bankType: l.kind || null, fingerprint: `wise:${l.ref}`
      }).returning({ id: bankTransactions.id })
      added++
      if (await autoMatch(tx, row!.id, l, account.ledgerAccountId)) matched++
    }
    if (added) await applyRules(tx, bankAccountId)
    return { added, matched }
  })
}

/** Lines already in the app for the Wise account, by their Wise reference. For tests and the screen. */
export async function wiseLinesIn(db: Db | Tx, bankAccountId: string) {
  return await db.select().from(bankTransactions).where(and(eq(bankTransactions.bankAccountId, bankAccountId), like(bankTransactions.fingerprint, 'wise:%')))
}

/**
 * One pass: asks Wise for the statement from a week before the last pass (or
 * from the start day) to now, and brings in what is new. A failure is kept to
 * show on the Bank tab and the Wise card.
 */
export async function syncWiseFeed(db: Db, c?: WiseConnection, api?: WiseApi) {
  c ??= await loadWise(db)
  if (!wiseReady(c)) return { connected: false, added: 0, matched: 0, problems: [] as string[] }
  const state = await loadWiseFeed(db)
  const startsOn = state.startsOn ?? firmToday()
  const session = wiseSession(c)
  const call = api ?? session.api
  const style = c.secrets!.style ?? 'dated'
  const weekBack = state.lastSyncedAt ? new Date(Date.parse(state.lastSyncedAt) - 7 * 86_400_000).toISOString().slice(0, 10) : startsOn
  const fromDay = weekBack > startsOn ? weekBack : startsOn
  const from = `${fromDay}T00:00:00.000Z`
  const to = new Date().toISOString()
  try {
    let body: any
    try {
      body = await call('GET', statementPath(style, c.settings.profileId!, c.settings.balanceId!, from, to))
    }
    catch (e: any) {
      if (style !== 'dated' || e?.wiseStatus !== 404) throw e
      body = await call('GET', statementPath('legacy', c.settings.profileId!, c.settings.balanceId!, from, to))
    }
    const { lines, endCents } = readStatement(body)
    // A line from before the start day (Wise's interval is in UTC) stays out.
    const r = await applyWiseStatement(db, c.settings.bankAccountId!, lines.filter(l => l.postedOn >= startsOn))
    await saveWiseFeed(db, { startsOn, lastSyncedAt: new Date().toISOString(), balanceCents: endCents, problem: null })
    return { connected: true, ...r, problems: [] as string[] }
  }
  catch (e: any) {
    const why = `Wise activity: ${e?.statusMessage ?? e?.message ?? 'Wise could not be reached.'}`
    await saveWiseFeed(db, { startsOn, problem: why })
    return { connected: true, added: 0, matched: 0, problems: [why] }
  }
}

/** For the Bank tab, in the shape the Plaid feed uses, keyed by our bank account. */
export async function wiseFeedForBank(db: Db | Tx) {
  const c = await loadWise(db)
  if (!wiseReady(c)) return {}
  const s = await loadWiseFeed(db)
  return {
    [c.settings.bankAccountId!]: {
      bankAccountId: c.settings.bankAccountId!, plaidAccountId: null, currentCents: s.balanceCents, balanceAt: s.lastSyncedAt,
      startsOn: s.startsOn, status: s.problem ? 'error' : 'ok', lastSyncedAt: s.lastSyncedAt, institution: 'Wise', pending: [] as { id: string, date: string, description: string, amountCents: number }[]
    }
  }
}
