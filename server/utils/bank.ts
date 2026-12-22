import { createHash, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { bankAccounts, billPayments, bankImports, bankMatches, bankReconciliations, bankRules, bankTransactions, contacts, expenses, invoiceCredits, invoices, journalEntries, journalLines, ledgerAccounts, matters, payments, users } from '../db/schema'
import { formatCents } from '#shared/practice'
import { invoiceSuggestions, parseBankFile, type BankReconcileView, type BankRuleInput, type OpenInvoice, type ReconcileItem } from '#shared/bank'
import { billSetSuggestion, billSuggestions, costSuggestions, type OpenBill, type UnpaidCost } from '#shared/bills'
import { pairSameDay } from '#shared/bankFeed'
import { lockInvoice, recalcInvoice, writeOffInvoice } from './billing'
import { openBills, payBill, removeBillPayment } from './bills'
import { postPaymentEntry, removePayment } from './trust'
import { TRUST_ONLY_ACCOUNTS, firmToday, ledgerFail, lockedThrough, postEntry, reverseEntry } from './ledger'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type BankTxn = typeof bankTransactions.$inferSelect

const fingerprint = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 40)

/** The bank accounts, each with how many lines wait for review and its balance in the books. */
export async function listBankAccounts(db: Db | Tx) {
  return await db.select({
    id: bankAccounts.id,
    name: bankAccounts.name,
    kind: bankAccounts.kind,
    ledgerAccountId: bankAccounts.ledgerAccountId,
    ledgerCode: ledgerAccounts.code,
    toReview: sql<number>`(select count(*) from bank_transactions t where t.bank_account_id = "bank_accounts"."id" and t.status = 'new')::int`,
    /** Lines already entered or matched, and lines left out, for the counts beside the review list. */
    done: sql<number>`(select count(*) from bank_transactions t where t.bank_account_id = "bank_accounts"."id" and t.status in ('posted', 'matched'))::int`,
    ignored: sql<number>`(select count(*) from bank_transactions t where t.bank_account_id = "bank_accounts"."id" and t.status = 'ignored')::int`,
    latest: sql<string | null>`(select max(t.posted_on) from bank_transactions t where t.bank_account_id = "bank_accounts"."id")::text`,
    /** Positive is money in the bank; for the card, positive is what is owed. */
    booksCents: sql<number>`(select coalesce(sum(case when a.type = 'asset' then l.debit_cents - l.credit_cents else l.credit_cents - l.debit_cents end), 0)
      from journal_lines l join ledger_accounts a on a.id = l.account_id where l.account_id = "bank_accounts"."ledger_account_id")::bigint`.mapWith(Number)
  }).from(bankAccounts)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, bankAccounts.ledgerAccountId))
    .orderBy(asc(bankAccounts.kind), asc(bankAccounts.name))
}

/**
 * Reads a bank file and, unless only previewing, saves the lines not already
 * here. Bringing the same file in again adds nothing.
 */
export async function importBankFile(tx: Tx, bankAccountId: string, input: { fileName: string, text: string, flip: boolean, preview: boolean }, userId: string | null) {
  const [account] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, bankAccountId)).limit(1)
  if (!account) throw ledgerFail(404, 'Bank account not found')
  let file
  try {
    file = parseBankFile(input.text, { flip: input.flip })
  }
  catch (e: any) {
    throw ledgerFail(400, e.message)
  }
  if (!file.rows.length) throw ledgerFail(400, 'No transactions could be read from this file.')
  const prints = file.rows.map(r => fingerprint(r.key))
  const existing = new Set((await tx.select({ f: bankTransactions.fingerprint }).from(bankTransactions)
    .where(and(eq(bankTransactions.bankAccountId, bankAccountId), inArray(bankTransactions.fingerprint, prints)))).map(r => r.f))
  const unseen = file.rows.map((r, i) => ({ ...r, fingerprint: prints[i]! })).filter(r => !existing.has(r.fingerprint))
  // Lines the bank feed already brought in for the same day and amount are not added again.
  const fed = unseen.length
    ? await tx.select({ id: bankTransactions.id, date: sql<string>`${bankTransactions.postedOn}::text`, amountCents: bankTransactions.amountCents }).from(bankTransactions)
      .where(and(eq(bankTransactions.bankAccountId, bankAccountId), sql`${bankTransactions.fingerprint} like 'plaid:%'`, inArray(bankTransactions.postedOn, [...new Set(unseen.map(r => r.postedOn))])))
      .orderBy(asc(bankTransactions.createdAt))
    : []
  const fromFeed = pairSameDay(unseen.map(r => ({ date: r.postedOn, amountCents: r.amountCents })), fed)
  const fresh = unseen.filter((_, i) => !fromFeed[i])
  const summary = {
    rowsRead: file.rows.length,
    added: fresh.length,
    duplicates: file.rows.length - fresh.length,
    /** Of the duplicates, how many the bank feed had already brought in. */
    fromFeed: unseen.length - fresh.length,
    skipped: file.skipped,
    columns: file.columns,
    from: file.rows.reduce((d, r) => r.postedOn < d ? r.postedOn : d, file.rows[0]!.postedOn),
    to: file.rows.reduce((d, r) => r.postedOn > d ? r.postedOn : d, file.rows[0]!.postedOn),
    moneyInCents: fresh.filter(r => r.amountCents > 0).reduce((n, r) => n + r.amountCents, 0),
    moneyOutCents: -fresh.filter(r => r.amountCents < 0).reduce((n, r) => n + r.amountCents, 0),
    sample: fresh.slice(0, 5).map(({ postedOn, description, amountCents }) => ({ postedOn, description, amountCents }))
  }
  if (input.preview || !fresh.length) return { saved: false, ...summary }
  const [imp] = await tx.insert(bankImports).values({ bankAccountId, fileName: input.fileName, rowsRead: summary.rowsRead, added: summary.added, duplicates: summary.duplicates, userId }).returning()
  for (let i = 0; i < fresh.length; i += 500) {
    await tx.insert(bankTransactions).values(fresh.slice(i, i + 500).map(r => ({
      bankAccountId, importId: imp!.id, postedOn: r.postedOn, description: r.description, amountCents: r.amountCents,
      checkNumber: r.checkNumber, bankType: r.bankType, fingerprint: r.fingerprint
    })))
  }
  await applyRules(tx, bankAccountId)
  return { saved: true, ...summary }
}

/** SQL that is true when rule `r` fits bank line `t`. Every condition the rule sets must hold. */
const ruleFits = (r = 'r') => `(${r}.bank_account_id is null or ${r}.bank_account_id = t.bank_account_id)
        and (${r}.direction = 'any' or (${r}.direction = 'out') = (t.amount_cents < 0))
        and (${r}.min_cents is null or abs(t.amount_cents) >= ${r}.min_cents)
        and (${r}.max_cents is null or abs(t.amount_cents) <= ${r}.max_cents)
        and (btrim(${r}.contains) = '' or case ${r}.text_match
          when 'exact' then lower(btrim(t.description)) = lower(btrim(${r}.contains))
          when 'starts' then position(lower(btrim(${r}.contains)) in lower(btrim(t.description))) = 1
          else position(lower(${r}.contains) in lower(t.description)) > 0 end)`
/**
 * When several rules fit, the most particular wins: the longest text, then
 * one that names a bank account, then the narrowest amount range, then one
 * that names money in or out, then the newest.
 */
const ruleOrder = (r = 'r') => `length(btrim(${r}.contains)) desc, (${r}.bank_account_id is not null) desc,
        (coalesce(${r}.max_cents, 2147483647)::bigint - coalesce(${r}.min_cents, 0)) asc, (${r}.direction = 'any') asc, ${r}.created_at desc`
const RULE_FITS = sql.raw(ruleFits())
const RULE_ORDER = sql.raw(ruleOrder())

/** Fills in a suggested account on lines waiting for review, from the saved rules. The most particular fitting rule wins. */
export async function applyRules(tx: Tx, bankAccountId?: string) {
  const pick = (column: string) => sql`(
      select ${sql.raw(column)} from bank_rules r
      join ledger_accounts a on a.id = r.account_id and not a.archived
      where r.active and ${RULE_FITS}
      order by ${RULE_ORDER} limit 1)`
  await tx.execute(sql`
    update bank_transactions t set suggested_account_id = ${pick('r.account_id')}, payee_id = coalesce(t.payee_id, ${pick('r.payee_id')})
    where t.status = 'new' and t.bank_account_id not in (select id from bank_accounts where kind = 'trust')
      ${bankAccountId ? sql`and t.bank_account_id = ${bankAccountId}` : sql``}`)
}

/** Lines waiting for review that a rule (saved or being drafted) would fit, for the rule editor. */
export async function linesFittingRule(db: Db | Tx, rule: BankRuleInput) {
  const rows = await db.execute<{ id: string, posted_on: string, description: string, amount_cents: number, bank: string, total: number }>(sql`
    with r as (select ${rule.contains}::text as contains, ${rule.textMatch}::text as text_match, ${rule.direction}::text as direction,
      ${rule.minCents}::int as min_cents, ${rule.maxCents}::int as max_cents, ${rule.bankAccountId}::uuid as bank_account_id)
    select t.id, t.posted_on::text, t.description, t.amount_cents, b.name as bank, count(*) over () as total
    from bank_transactions t cross join r join bank_accounts b on b.id = t.bank_account_id
    where t.status = 'new' and b.kind <> 'trust' and ${RULE_FITS}
    order by t.posted_on desc limit 8`)
  const list = [...rows]
  return { count: Number(list[0]?.total ?? 0), sample: list.map(l => ({ id: l.id, postedOn: l.posted_on, description: l.description, amountCents: Number(l.amount_cents), bank: l.bank })) }
}

/** Saves a new rule, or changes one, and refreshes the suggestions on lines waiting for review. */
export async function saveRule(tx: Tx, id: string | null, rule: BankRuleInput) {
  const [account] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, rule.accountId)).limit(1)
  if (!account || account.archived) throw ledgerFail(400, 'Choose an account that is in use.')
  if (account.systemKey && TRUST_ONLY_ACCOUNTS.includes(account.systemKey)) throw ledgerFail(409, `"${account.name}" changes only through the Trust screens.`)
  if (rule.bankAccountId) {
    const [bank] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, rule.bankAccountId)).limit(1)
    if (!bank) throw ledgerFail(400, 'That bank account no longer exists.')
    if (bank.kind === 'trust') throw ledgerFail(400, 'Trust lines are matched to trust entries, so rules do not apply to them.')
  }
  const values = { ...rule, contains: rule.contains.trim(), updatedAt: new Date() }
  let row
  if (id) {
    const [before] = await tx.select().from(bankRules).where(eq(bankRules.id, id)).for('update').limit(1)
    if (!before) throw ledgerFail(404, 'Rule not found')
    ;[row] = await tx.update(bankRules).set(values).where(eq(bankRules.id, id)).returning()
    await applyRules(tx)
    return { before, after: row! }
  }
  ;[row] = await tx.insert(bankRules).values(values).returning()
  await applyRules(tx)
  return { before: null, after: row! }
}

async function lockTxn(tx: Tx, id: string) {
  const [row] = await tx.select().from(bankTransactions).where(eq(bankTransactions.id, id)).for('update').limit(1)
  if (!row) throw ledgerFail(404, 'Bank transaction not found')
  const [account] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, row.bankAccountId)).limit(1)
  return { row, account: account! }
}
const mustBeNew = (row: BankTxn) => {
  if (row.status !== 'new') throw ledgerFail(409, 'This transaction has already been dealt with. Undo it first to change it.')
}

/**
 * Enters a bank line in the books under one account, or split across several.
 * Money out debits the chosen accounts and credits the bank; money in does the reverse.
 */
export async function categorize(tx: Tx, id: string, input: { splits: { accountId: string, amountCents: number }[], note?: string | null, remember?: string | null, payeeId?: string | null, matterExpense?: { matterId: string, description?: string | null } | null, paysExpenseId?: string | null }, userId: string | null) {
  const { row, account } = await lockTxn(tx, id)
  mustBeNew(row)
  // Every dollar in trust belongs to a client, so it is recorded on a matter's trust ledger and only matched here.
  if (account.kind === 'trust') throw ledgerFail(409, 'Trust money is recorded on the matter\'s trust ledger. Record it on the Trust screen, then match this line to it.')
  const total = Math.abs(row.amountCents)
  if (input.splits.reduce((n, s) => n + s.amountCents, 0) !== total) throw ledgerFail(400, 'The parts do not add up to the transaction amount.')
  const ids = [...new Set(input.splits.map(s => s.accountId))]
  const accounts = await tx.select().from(ledgerAccounts).where(inArray(ledgerAccounts.id, ids))
  if (accounts.length !== ids.length) throw ledgerFail(400, 'One of the accounts no longer exists.')
  for (const a of accounts) {
    if (a.id === account.ledgerAccountId) throw ledgerFail(400, 'Choose a different account from the bank account itself.')
    if (a.systemKey && TRUST_ONLY_ACCOUNTS.includes(a.systemKey)) throw ledgerFail(409, `"${a.name}" changes only through the Trust screens. Record trust money there.`)
    if (a.archived) throw ledgerFail(409, `"${a.name}" is archived.`)
  }
  const out = row.amountCents < 0
  const payeeId = input.payeeId === undefined ? row.payeeId : input.payeeId
  if (payeeId && payeeId !== row.payeeId) {
    const [payee] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, payeeId)).limit(1)
    if (!payee) throw ledgerFail(400, 'That payee is no longer in your contacts.')
  }
  // A client cost: the same charge goes on the matter, to be billed on its next invoice.
  let expenseId: string | null = null
  let tag: { matterId?: string, clientId?: string } = {}
  let costAccount: 'client_costs_advanced' | 'client_costs_paid' | null = null
  if (input.matterExpense && input.paysExpenseId) throw ledgerFail(400, 'Either put the charge on a matter or say which cost it paid, not both.')
  if (input.paysExpenseId) {
    // A cost already on the matter (often brought over from Clio): this line is its payment, so no second cost is made.
    if (!out) throw ledgerFail(400, 'Only money going out can pay a matter cost.')
    if (input.splits.length !== 1) throw ledgerFail(400, 'A line that pays a matter cost goes to one account.')
    const [cost] = await tx.select({ e: expenses, clientId: matters.clientId }).from(expenses).innerJoin(matters, eq(matters.id, expenses.matterId))
      .where(eq(expenses.id, input.paysExpenseId)).for('update').limit(1)
    if (!cost) throw ledgerFail(400, 'That cost is no longer on the matter.')
    const open = await unpaidCosts(tx)
    if (!open.some(c => c.id === cost.e.id)) throw ledgerFail(409, 'That cost is already tied to a payment.')
    if (cost.e.amountCents !== total) throw ledgerFail(400, 'The cost and the bank line are for different amounts.')
    if (!cost.e.vendorId && payeeId) await tx.update(expenses).set({ vendorId: payeeId }).where(eq(expenses.id, cost.e.id))
    expenseId = cost.e.id
    tag = { matterId: cost.e.matterId, clientId: cost.clientId }
    // Billable: money advanced for the client, repaid with their invoice. Not billable: the firm's own cost.
    costAccount = cost.e.billable ? 'client_costs_advanced' : 'client_costs_paid'
  }
  if (input.matterExpense) {
    if (!out) throw ledgerFail(400, 'Only money going out can be put on a matter as a cost.')
    if (input.splits.length !== 1) throw ledgerFail(400, 'Enter the part for the matter as its own line; a split cannot be put on one matter.')
    if (!userId) throw ledgerFail(400, 'A client cost needs a signed-in user.')
    const [matter] = await tx.select({ id: matters.id, clientId: matters.clientId }).from(matters).where(eq(matters.id, input.matterExpense.matterId)).limit(1)
    if (!matter) throw ledgerFail(400, 'That matter no longer exists.')
    const [expense] = await tx.insert(expenses).values({
      matterId: matter.id, userId, incurredOn: row.postedOn, amountCents: total,
      description: input.matterExpense.description || row.description, kind: 'hard', billable: true, vendorId: payeeId ?? null
    }).returning({ id: expenses.id })
    expenseId = expense!.id
    tag = { matterId: matter.id, clientId: matter.clientId }
  }
  // Money sent to Wise often shows there before Chase does. Tie it to the deposit waiting there and,
  // when the whole line was entered to Wise, split off what Wise kept as a fee.
  let splits = input.splits
  const arrived: Awaited<ReturnType<typeof waitingWiseDeposits>> = []
  if (out && !expenseId) {
    const deposits = await waitingWiseDeposits(tx)
    for (const s of input.splits) {
      const here = deposits.filter(d => d.ledgerAccountId === s.accountId)
      if (!here.length || input.splits.filter(o => o.accountId === s.accountId).length > 1) continue
      const d = arrivedAs({ postedOn: row.postedOn, amountCents: s.amountCents }, here, await unmatchedBookLines(tx, s.accountId))
      if (!d) continue
      if (d.amountCents !== s.amountCents) {
        const fees = input.splits.length === 1 ? await feeAccount(tx) : undefined
        if (!fees) continue
        splits = [{ ...s, amountCents: d.amountCents }, { accountId: fees.id, amountCents: s.amountCents - d.amountCents }]
      }
      arrived.push(d)
    }
  }
  const bank = { account: { id: account.ledgerAccountId } }
  const parts = splits.map(s => ({ account: costAccount ?? { id: s.accountId }, ...tag, ...(out ? { debitCents: s.amountCents } : { creditCents: s.amountCents }) }))
  const entryId = await postEntry(tx, {
    date: row.postedOn,
    memo: input.note ? `${row.description} (${input.note})` : row.description,
    source: 'bank',
    userId,
    lines: out ? [...parts, { ...bank, creditCents: total }] : [{ ...bank, debitCents: total }, ...parts]
  })
  const [after] = await tx.update(bankTransactions)
    .set({ status: 'posted', journalEntryId: entryId, note: input.note ?? null, payeeId: payeeId ?? null, expenseId, paidExistingExpense: !!input.paysExpenseId, updatedAt: new Date() })
    .where(eq(bankTransactions.id, id)).returning()
  if (input.remember && input.splits.length === 1) {
    // A quick "remember" is a plain text rule for this bank account and this direction of money.
    // It replaces an earlier plain rule for the same text, never one with an amount range.
    const direction = out ? 'out' : 'in'
    const [same] = await tx.select({ id: bankRules.id }).from(bankRules)
      .where(and(sql`lower(btrim(${bankRules.contains})) = lower(btrim(${input.remember}))`, sql`${bankRules.bankAccountId} is not distinct from ${account.id}`,
        eq(bankRules.textMatch, 'contains'), sql`${bankRules.direction} in ('any', ${direction})`, isNull(bankRules.minCents), isNull(bankRules.maxCents))).limit(1)
    if (same) await tx.update(bankRules).set({ accountId: input.splits[0]!.accountId, payeeId: payeeId ?? null, active: true, updatedAt: new Date() }).where(eq(bankRules.id, same.id))
    else await tx.insert(bankRules).values({ contains: input.remember.trim(), direction, bankAccountId: account.id, accountId: input.splits[0]!.accountId, payeeId: payeeId ?? null })
    await applyRules(tx, account.id)
  }
  for (const d of arrived) {
    const [side] = await tx.select({ id: journalLines.id }).from(journalLines).where(and(eq(journalLines.entryId, entryId), eq(journalLines.accountId, d.ledgerAccountId))).limit(1)
    await matchToBooks(tx, d.id, [side!.id], userId)
  }
  return after!
}

/** `group` is set on online payments: Confido's id for the deposit that carried them, so a deposit holding several is matched to all of them at once. */
export interface MatchCandidate { lineId: string, entryId: string, date: string, memo: string, source: string, amountCents: number, group?: string | null }

/** Lines from the Wise statement carry its reference in their fingerprint. */
const isWiseDeposit = (row: { fingerprint: string, amountCents: number }) => row.amountCents > 0 && row.fingerprint.startsWith('wise:')
/**
 * The most Wise may keep from a top-up for it still to count as that top-up,
 * the rest being Wise's fee: 1% of what was sent, at least $1 and at most $10.
 * Wise kept about 0.17% on the ACH top-ups pulled from Chase in December 2026.
 */
export const topUpFeeAllowedCents = (sentCents: number) => Math.min(1000, Math.max(100, Math.floor(sentCents / 100)))
type BookLine = MatchCandidate & { in: boolean }
const withinWeek = (a: string, b: string) => Math.abs(daysBetween(a, b)) <= 7
/** Top-ups in the books a little larger than a Wise deposit: Wise kept a fee. */
const shortTopUps = (row: { postedOn: string, amountCents: number }, lines: BookLine[]) =>
  lines.filter(l => l.in && l.amountCents > row.amountCents && l.amountCents - row.amountCents <= topUpFeeAllowedCents(l.amountCents) && withinWeek(l.date, row.postedOn))
/** The one top-up a Wise deposit can be: the only one of its amount within a week or, failing that, the only one a little larger. */
export function topUpFor(row: { postedOn: string, amountCents: number }, lines: BookLine[]) {
  const same = lines.filter(l => l.in && l.amountCents === row.amountCents && withinWeek(l.date, row.postedOn))
  const fits = same.length ? same : shortTopUps(row, lines)
  return fits.length === 1 ? fits[0]! : null
}

/** Matches a Wise deposit to its top-up without being asked. A fee that would fall in closed books is left for review. */
export async function matchTopUp(tx: Tx, id: string, topUp: BookLine, userId: string | null) {
  const { row } = await lockTxn(tx, id)
  if (topUp.amountCents !== row.amountCents) {
    const lock = await lockedThrough(tx)
    if ((lock && row.postedOn <= lock) || !await feeAccount(tx)) return false
  }
  await matchToBooks(tx, id, [topUp.lineId], userId)
  return true
}

const feeAccount = async (tx: Db | Tx) => (await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts)
  .where(and(eq(ledgerAccounts.code, '6050'), eq(ledgerAccounts.archived, false))).limit(1))[0]

/** Deposits on accounts Wise feeds that still wait for review. */
async function waitingWiseDeposits(db: Db | Tx) {
  return await db.select({ id: bankTransactions.id, postedOn: bankTransactions.postedOn, amountCents: bankTransactions.amountCents, ledgerAccountId: bankAccounts.ledgerAccountId })
    .from(bankTransactions).innerJoin(bankAccounts, eq(bankAccounts.id, bankTransactions.bankAccountId))
    .where(and(eq(bankTransactions.status, 'new'), sql`${bankTransactions.amountCents} > 0 and ${bankTransactions.fingerprint} like 'wise:%'`))
}
/**
 * The waiting deposit that money sent to Wise arrived as, if only one can be
 * it: the same amount or, failing that, a little less, Wise having kept a fee.
 * A deposit something already in the books could also be is left alone.
 */
function arrivedAs<T extends { postedOn: string, amountCents: number }>(sent: { postedOn: string, amountCents: number }, deposits: T[], open: BookLine[]) {
  const line: BookLine = { lineId: 'this', entryId: 'this', date: sent.postedOn, memo: '', source: 'bank', amountCents: Math.abs(sent.amountCents), in: true }
  const mine = deposits.filter(d => topUpFor(d, [...open, line]) === line)
  const same = mine.filter(d => d.amountCents === line.amountCents)
  const fits = same.length ? same : mine
  return fits.length === 1 ? fits[0]! : null
}

/**
 * Lines already in the books that a bank line could be: on the same bank
 * account, moving money the same way, not yet claimed by another bank line,
 * and not the bank side of an entry made from one of this account's own
 * lines. (The far side of such an entry does count: a card payment entered
 * from checking is what the payment line on the card statement matches.)
 * Reversed entries and their reversals never reached the bank, so they are left out.
 */
export async function unmatchedBookLines(db: Db | Tx, ledgerAccountId: string): Promise<(MatchCandidate & { in: boolean })[]> {
  const rows = await db.select({
    lineId: journalLines.id,
    entryId: journalEntries.id,
    date: journalEntries.date,
    memo: journalEntries.memo,
    source: journalEntries.source,
    debitCents: journalLines.debitCents,
    creditCents: journalLines.creditCents,
    depositId: payments.onlineDepositId,
    billGroup: billPayments.paymentGroup,
    billCents: billPayments.amountCents
  }).from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(bankMatches, eq(bankMatches.journalLineId, journalLines.id))
    .leftJoin(payments, eq(payments.journalEntryId, journalEntries.id))
    .leftJoin(billPayments, eq(billPayments.journalEntryId, journalEntries.id))
    .where(and(
      eq(journalLines.accountId, ledgerAccountId),
      isNull(bankMatches.journalLineId),
      // The bank's own side of an entry made from one of its lines is already accounted for.
      sql`not exists (select 1 from bank_transactions bt join bank_accounts ba on ba.id = bt.bank_account_id
        where bt.journal_entry_id = ${journalEntries.id} and ba.ledger_account_id = ${journalLines.accountId})`,
      isNull(journalEntries.reversesId),
      sql`not exists (select 1 from journal_entries r where r.reverses_id = ${journalEntries.id})`
    ))
    .orderBy(desc(journalEntries.date))
    .limit(5000)
  // Bills paid with one payment go out in one bank line, and their fee shares in another.
  const groupOf = (r: typeof rows[number]) => r.depositId
    ? `deposit:${r.depositId}`
    : r.billGroup ? `${(r.debitCents || r.creditCents) === r.billCents ? 'billpay' : 'billfee'}:${r.billGroup}` : null
  return rows.map(r => ({ lineId: r.lineId, entryId: r.entryId, date: r.date, memo: r.memo, source: r.source, in: r.debitCents > 0, amountCents: r.debitCents || r.creditCents, group: groupOf(r) }))
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000)
/** A deposit can reach the bank up to three weeks after it was recorded, and be recorded a few days after. */
const near = (bankDay: string, bookDay: string) => {
  const d = daysBetween(bankDay, bookDay)
  return d >= -5 && d <= 21
}

/** Candidates for one bank line: same direction and close in date. `exact` marks one whose amount is the whole line. */
export function candidatesFor(row: { postedOn: string, amountCents: number, fingerprint?: string }, lines: (MatchCandidate & { in: boolean })[]) {
  const total = Math.abs(row.amountCents)
  const near_ = lines.filter(l => l.in === row.amountCents > 0 && l.amountCents <= total && near(row.postedOn, l.date))
  // Several book lines that together make up the whole amount: the lines of one entry, as when Gusto takes a
  // payroll run's net pay and taxes in one withdrawal, or online payments Confido paid out in one deposit.
  const groupOf = (l: { entryId: string, group?: string | null }) => l.group ?? l.entryId
  const together = new Map<string, string[]>()
  if (!near_.some(l => l.amountCents === total)) {
    const byGroup = new Map<string, typeof near_>()
    for (const l of near_) byGroup.set(groupOf(l), [...(byGroup.get(groupOf(l)) ?? []), l])
    for (const [key, ls] of byGroup) {
      if (ls.length > 1 && ls.reduce((n, l) => n + l.amountCents, 0) === total) together.set(key, ls.map(l => l.lineId))
    }
  }
  // A Wise deposit can also be a slightly larger top-up, less the fee Wise kept.
  const short = isWiseDeposit({ fingerprint: '', ...row }) ? shortTopUps(row, lines) : []
  const only = short.length === 1 && !together.size && !near_.some(l => l.amountCents === total)
  const lessFee = short.map(({ in: _in, group: _group, ...l }) => ({ ...l, exact: only, together: null as string[] | null, feeCents: l.amountCents - total }))
  return near_
    .map(({ in: _in, group: _group, ...l }) => {
      const group = together.get(_group ?? l.entryId)
      return { ...l, exact: l.amountCents === total || group?.[0] === l.lineId, together: group ?? null, feeCents: 0 }
    })
    .concat(lessFee)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || Number(!!b.together) - Number(!!a.together) || Math.abs(daysBetween(row.postedOn, a.date)) - Math.abs(daysBetween(row.postedOn, b.date)))
    .slice(0, 12)
}

/**
 * Ties a bank line to one or more lines already in the books, which together
 * must equal it. Nothing new is posted, except for a Wise deposit a little
 * short of its top-up: the fee Wise kept is booked to 6050 from the Wise
 * balance on the deposit's day, and matched along with the top-up. Undo
 * reverses the fee and frees the top-up.
 */
export async function matchToBooks(tx: Tx, id: string, lineIds: string[], userId: string | null = null) {
  const { row, account } = await lockTxn(tx, id)
  mustBeNew(row)
  const unique = [...new Set(lineIds)]
  const open = (await unmatchedBookLines(tx, account.ledgerAccountId)).filter(l => unique.includes(l.lineId))
  if (open.length !== unique.length) throw ledgerFail(409, 'One of those entries is no longer available to match.')
  if (open.some(l => l.in !== row.amountCents > 0)) throw ledgerFail(400, 'That entry moves money the other way.')
  let feeEntryId: string | null = null
  if (open.reduce((n, l) => n + l.amountCents, 0) !== Math.abs(row.amountCents)) {
    const topUp = open.length === 1 && isWiseDeposit(row) ? shortTopUps(row, open)[0] : undefined
    if (!topUp) throw ledgerFail(400, 'The entries chosen do not add up to the transaction amount.')
    const fees = await feeAccount(tx)
    if (!fees) throw ledgerFail(409, 'Wise kept a fee on this top-up, but account 6050 for bank fees is missing or archived.')
    const feeCents = topUp.amountCents - row.amountCents
    feeEntryId = await postEntry(tx, {
      date: row.postedOn,
      memo: `Wise fee kept on a top-up: ${formatCents(topUp.amountCents)} sent, ${formatCents(row.amountCents)} added`,
      source: 'bank',
      userId,
      lines: [{ account: { id: fees.id }, debitCents: feeCents }, { account: { id: account.ledgerAccountId }, creditCents: feeCents }]
    })
    const [feeLine] = await tx.select({ id: journalLines.id }).from(journalLines)
      .where(and(eq(journalLines.entryId, feeEntryId), eq(journalLines.accountId, account.ledgerAccountId))).limit(1)
    unique.push(feeLine!.id)
  }
  await tx.insert(bankMatches).values(unique.map(journalLineId => ({ bankTransactionId: id, journalLineId })))
  const [after] = await tx.update(bankTransactions).set({ status: 'matched', journalEntryId: feeEntryId, updatedAt: new Date() }).where(eq(bankTransactions.id, id)).returning()
  return after!
}

export async function ignoreTxn(tx: Tx, id: string, note?: string | null) {
  const { row } = await lockTxn(tx, id)
  mustBeNew(row)
  const [after] = await tx.update(bankTransactions).set({ status: 'ignored', note: note ?? null, updatedAt: new Date() }).where(eq(bankTransactions.id, id)).returning()
  return after!
}

/** Puts a line back in the review list. What it posted is reversed on its own date; what it matched is released. */
export async function undoTxn(tx: Tx, id: string, userId: string | null) {
  const { row } = await lockTxn(tx, id)
  if (row.status === 'new') throw ledgerFail(409, 'There is nothing to undo on this transaction.')
  if (row.expenseId && !row.paidExistingExpense) {
    const [expense] = await tx.select().from(expenses).where(eq(expenses.id, row.expenseId)).limit(1)
    if (expense?.invoiceId) throw ledgerFail(409, 'This charge is on an invoice for its matter. Take it off the invoice first.')
    if (expense) await tx.delete(expenses).where(eq(expenses.id, expense.id))
  }
  if (row.status === 'posted' && row.journalEntryId) {
    await reverseEntry(tx, row.journalEntryId, { date: row.postedOn, memo: `Undone: ${row.description}`, userId })
  }
  if (row.status === 'matched') {
    await tx.delete(bankMatches).where(eq(bankMatches.bankTransactionId, id))
    // A shortfall written off along with the payment is owed again.
    const credits = await tx.delete(invoiceCredits).where(eq(invoiceCredits.bankTransactionId, id)).returning({ invoiceId: invoiceCredits.invoiceId })
    // Payments that were recorded from this deposit come back off their invoices.
    const made = await tx.select({ id: payments.id }).from(payments).where(eq(payments.bankTransactionId, id))
    // Reversed on the deposit's own date, so no period shows a payment that was never kept.
    for (const p of made) await removePayment(tx, p.id, userId, row.postedOn)
    for (const invoiceId of new Set(credits.map(c => c.invoiceId))) await recalcInvoice(tx, invoiceId)
    // The same for bill payments recorded from this withdrawal or charge.
    const billsPaid = await tx.select({ id: billPayments.id }).from(billPayments).where(eq(billPayments.bankTransactionId, id))
    for (const p of billsPaid) await removeBillPayment(tx, p.id, userId, row.postedOn)
    // A match that booked a difference of its own (a Wise top-up fee) takes that entry back too.
    if (row.journalEntryId) await reverseEntry(tx, row.journalEntryId, { date: row.postedOn, memo: `Undone: ${row.description}`, userId })
  }
  const [after] = await tx.update(bankTransactions).set({ status: 'new', journalEntryId: null, expenseId: null, paidExistingExpense: false, note: null, updatedAt: new Date() }).where(eq(bankTransactions.id, id)).returning()
  await applyRules(tx, row.bankAccountId)
  return after!
}

/**
 * Hard costs on matters that nothing has paid yet: not entered from a bank
 * line, not on a vendor expense, not a payment fee. Brought over from Clio or
 * entered by hand, they wait here for the bank line that paid them.
 */
export async function unpaidCosts(db: Db | Tx): Promise<UnpaidCost[]> {
  const rows = await db.execute<Record<string, string | number | boolean | null>>(sql`
    select e.id, e.matter_id, m.title as matter, e.incurred_on::text as incurred_on, e.amount_cents, e.description, v.display_name as vendor, e.billable, (e.clio_id is not null) as from_clio
    from expenses e join matters m on m.id = e.matter_id left join contacts v on v.id = e.vendor_id
    where e.kind = 'hard' and e.bill_payment_id is null and not e.written_off
      and not exists (select 1 from bank_transactions bt where bt.expense_id = e.id)
      and not exists (select 1 from bill_lines bl where bl.expense_id = e.id)
      and e.incurred_on >= (current_date - 400)
    order by e.incurred_on desc limit 3000`)
  return [...rows].map(r => ({
    id: String(r.id), matterId: String(r.matter_id), matter: String(r.matter), incurredOn: String(r.incurred_on), amountCents: Number(r.amount_cents),
    description: String(r.description ?? ''), vendor: r.vendor == null ? null : String(r.vendor), billable: !!r.billable, fromClio: !!r.from_clio
  }))
}

/** Posts each chosen line to the account its rule suggests. Lines without a suggestion are left alone. */
export async function acceptSuggestions(tx: Tx, ids: string[], userId: string | null) {
  const rows = await tx.select().from(bankTransactions).where(and(inArray(bankTransactions.id, ids), eq(bankTransactions.status, 'new'))).orderBy(asc(bankTransactions.postedOn))
  const trust = new Set((await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.kind, 'trust'))).map(a => a.id))
  let posted = 0
  for (const row of rows) {
    if (!row.suggestedAccountId || trust.has(row.bankAccountId)) continue
    await categorize(tx, row.id, { splits: [{ accountId: row.suggestedAccountId, amountCents: Math.abs(row.amountCents) }] }, userId)
    posted++
  }
  return { posted, left: ids.length - posted }
}

/** Bank lines for the review screen, with what each was posted to or what it could be matched with. */
export async function listBankTransactions(db: Db | Tx, filter: { bankAccountId: string, status: 'new' | 'done' | 'ignored', limit: number }) {
  const [account] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, filter.bankAccountId)).limit(1)
  if (!account) throw ledgerFail(404, 'Bank account not found')
  const statuses = filter.status === 'done' ? ['posted', 'matched'] : [filter.status]
  const rows = await db.select().from(bankTransactions)
    .where(and(eq(bankTransactions.bankAccountId, account.id), inArray(bankTransactions.status, statuses)))
    .orderBy(desc(bankTransactions.postedOn), desc(bankTransactions.createdAt), asc(bankTransactions.id))
    .limit(filter.limit)
  if (filter.status === 'new') {
    const lines = await unmatchedBookLines(db, account.ledgerAccountId)
    const open = account.kind === 'checking' && rows.some(r => r.amountCents > 0) ? await openInvoices(db) : []
    const out = account.kind !== 'trust' && rows.some(r => r.amountCents < 0)
    const owed = out ? await openBills(db) : []
    const costs = out ? await unpaidCosts(db) : []
    // Lines a rule sends to Wise, when the deposit is there already: shown split into what arrived and Wise's fee.
    const deposits = out ? await waitingWiseDeposits(db) : []
    const wiseOpen = new Map<string, BookLine[]>()
    for (const id of new Set(deposits.map(d => d.ledgerAccountId))) wiseOpen.set(id, await unmatchedBookLines(db, id))
    const fees = deposits.length ? await feeAccount(db) : undefined
    const topUp = (r: BankTxn) => {
      if (r.amountCents >= 0 || !r.suggestedAccountId || !fees) return null
      const d = arrivedAs(r, deposits.filter(x => x.ledgerAccountId === r.suggestedAccountId), wiseOpen.get(r.suggestedAccountId) ?? [])
      const feeCents = d ? -r.amountCents - d.amountCents : 0
      return feeCents > 0 ? { arrivedCents: d!.amountCents, feeCents, feeAccountId: fees.id } : null
    }
    return rows.map(r => ({ ...r, candidates: candidatesFor(r, lines), invoices: invoiceSuggestions(r, open), bills: billSuggestions(r, owed), billSet: billSetSuggestion(r, owed), costs: costSuggestions(r, costs), topUp: topUp(r), postedTo: [] as string[] }))
  }
  const entryIds = rows.map(r => r.journalEntryId).filter((v): v is string => !!v)
  const posted = entryIds.length
    ? await db.select({ entryId: journalLines.entryId, name: ledgerAccounts.name, code: ledgerAccounts.code })
        .from(journalLines).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.accountId))
        .where(and(inArray(journalLines.entryId, entryIds), sql`${journalLines.accountId} <> ${account.ledgerAccountId}`))
    : []
  const matched = rows.some(r => r.status === 'matched')
    ? await db.select({ bankTransactionId: bankMatches.bankTransactionId, memo: journalEntries.memo })
        .from(bankMatches).innerJoin(journalLines, eq(journalLines.id, bankMatches.journalLineId)).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .where(inArray(bankMatches.bankTransactionId, rows.filter(r => r.status === 'matched').map(r => r.id)))
    : []
  return rows.map(r => ({
    ...r,
    candidates: [] as ReturnType<typeof candidatesFor>,
    invoices: [] as OpenInvoice[],
    bills: [] as OpenBill[],
    billSet: null as OpenBill[] | null,
    costs: [] as UnpaidCost[],
    topUp: null,
    postedTo: r.status === 'matched'
      ? matched.filter(m => m.bankTransactionId === r.id).map(m => m.memo)
      : posted.filter(p => p.entryId === r.journalEntryId).map(p => `${p.code} ${p.name}`)
  }))
}

export async function listRules(db: Db | Tx) {
  const rules = await db.select({
    id: bankRules.id, contains: bankRules.contains, textMatch: bankRules.textMatch, direction: bankRules.direction,
    minCents: bankRules.minCents, maxCents: bankRules.maxCents, active: bankRules.active,
    bankAccountId: bankRules.bankAccountId, bankAccount: bankAccounts.name,
    payeeId: bankRules.payeeId, payee: contacts.displayName,
    accountId: bankRules.accountId, accountCode: ledgerAccounts.code, accountName: ledgerAccounts.name,
    createdAt: bankRules.createdAt, updatedAt: bankRules.updatedAt
  }).from(bankRules)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, bankRules.accountId))
    .leftJoin(bankAccounts, eq(bankAccounts.id, bankRules.bankAccountId))
    .leftJoin(contacts, eq(contacts.id, bankRules.payeeId))
    .orderBy(asc(sql`lower(${bankRules.contains})`), asc(bankRules.minCents))
  // How many lines waiting for review each rule is the one suggesting for.
  const usage = await db.execute<{ id: string, waiting: number }>(sql`
    select w.id, count(*) as waiting
    from bank_transactions t join bank_accounts b on b.id = t.bank_account_id and b.kind <> 'trust'
    cross join lateral (select r.id from bank_rules r join ledger_accounts a on a.id = r.account_id and not a.archived
      where r.active and ${RULE_FITS} order by ${RULE_ORDER} limit 1) w
    where t.status = 'new'
    group by w.id`)
  const waiting = new Map([...usage].map(u => [u.id, Number(u.waiting)]))
  return rules.map(r => ({ ...r, waiting: waiting.get(r.id) ?? 0 }))
}

/**
 * Checks a bank account against its statement. Because the bank's own lines
 * are brought in, nothing needs ticking: the statement should equal the books,
 * less what the books hold that had not reached the bank by that date, plus
 * what the bank shows that the books did not yet hold. For the card, the
 * statement and books figures are the amount owed.
 */
export async function reconcileBank(db: Db | Tx, bankAccountId: string, input: { date: string, balanceCents: number }): Promise<BankReconcileView> {
  const [account] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, bankAccountId)).limit(1)
  if (!account) throw ledgerFail(404, 'Bank account not found')
  if (input.date > firmToday()) throw ledgerFail(400, 'The statement date cannot be in the future.')
  const D = input.date
  // +1 for checking, where a positive balance is money in the bank; -1 for the card, where it is money owed.
  const sign = account.kind === 'credit_card' ? -1 : 1
  const lines = [...await db.execute<{ date: string, memo: string, amount: string, reverses: string | null, reversed_on: string | null, opening: boolean, cleared_on: string | null }>(sql`
    select e.date::text as date, e.memo, (l.debit_cents - l.credit_cents)::text as amount, e.reverses_id::text as reverses,
      (select r.date::text from journal_entries r where r.reverses_id = e.id limit 1) as reversed_on,
      exists (select 1 from journal_lines o join ledger_accounts oa on oa.id = o.account_id where o.entry_id = e.id and oa.system_key in ('opening_balances', 'retained_earnings')) as opening,
      coalesce(
        (select bt.posted_on::text from bank_matches m join bank_transactions bt on bt.id = m.bank_transaction_id where m.journal_line_id = l.id limit 1),
        (select bt.posted_on::text from bank_transactions bt where bt.journal_entry_id = e.id and bt.bank_account_id = ${account.id} limit 1)
      ) as cleared_on
    from journal_lines l join journal_entries e on e.id = l.entry_id
    where l.account_id = ${account.ledgerAccountId}
    order by e.date, e.created_at`)].map(r => ({ ...r, amount: Number(r.amount) }))
  const books = lines.filter(l => l.date <= D).reduce((n, l) => n + l.amount, 0)
  const items: ReconcileItem[] = []
  for (const l of lines) {
    if (l.opening || l.reverses) continue
    if (l.date <= D && !(l.reversed_on && l.reversed_on <= D) && (!l.cleared_on || l.cleared_on > D)) {
      items.push({ date: l.date, label: l.memo, amountCents: l.amount, kind: 'books_only' })
    }
    else if (l.date > D && l.cleared_on && l.cleared_on <= D && !l.reversed_on) {
      items.push({ date: l.cleared_on, label: l.memo, amountCents: l.amount, kind: 'bank_only' })
    }
  }
  const waiting = await db.select().from(bankTransactions)
    .where(and(eq(bankTransactions.bankAccountId, account.id), inArray(bankTransactions.status, ['new', 'ignored']), sql`${bankTransactions.postedOn} <= ${D}`))
    .orderBy(asc(bankTransactions.postedOn))
  for (const t of waiting) {
    items.push({ date: t.postedOn, label: t.status === 'ignored' ? `${t.description} (left out of the books)` : `${t.description} (waiting for review)`, amountCents: t.amountCents, kind: 'bank_only' })
  }
  const booksOnly = items.filter(i => i.kind === 'books_only').reduce((n, i) => n + i.amountCents, 0)
  const bankOnly = items.filter(i => i.kind === 'bank_only').reduce((n, i) => n + i.amountCents, 0)
  const expectedCents = sign * (books - booksOnly + bankOnly)
  return {
    date: D,
    kind: account.kind,
    statementCents: input.balanceCents,
    booksCents: sign * books,
    expectedCents,
    differenceCents: input.balanceCents - expectedCents,
    agrees: input.balanceCents === expectedCents,
    items: items.sort((a, b) => a.date.localeCompare(b.date)),
    toReview: waiting.filter(t => t.status === 'new').length
  }
}

/** Saves a reconciliation as a fixed record. Only one that agrees can be saved. */
export async function completeBankReconciliation(tx: Tx, bankAccountId: string, input: { date: string, balanceCents: number }, userId: string | null) {
  const view = await reconcileBank(tx, bankAccountId, input)
  if (!view.agrees) throw ledgerFail(409, 'The statement and the books do not agree yet, so this cannot be recorded.')
  const [row] = await tx.insert(bankReconciliations).values({
    bankAccountId, statementDate: input.date, statementBalanceCents: input.balanceCents, result: view, completedBy: userId
  }).returning()
  return row!
}

export async function listBankReconciliations(db: Db | Tx, bankAccountId: string) {
  return await db.select({
    id: bankReconciliations.id,
    statementDate: bankReconciliations.statementDate,
    statementBalanceCents: bankReconciliations.statementBalanceCents,
    completedAt: bankReconciliations.completedAt,
    by: users.name
  }).from(bankReconciliations)
    .leftJoin(users, eq(users.id, bankReconciliations.completedBy))
    .where(eq(bankReconciliations.bankAccountId, bankAccountId))
    .orderBy(desc(bankReconciliations.statementDate), desc(bankReconciliations.completedAt))
    .limit(36)
}

/** Contacts and matters to choose from on the Bank tab. Served here so the accountant, who cannot open Contacts or Matters, can still pick them. */
export async function bankPickLists(db: Db | Tx) {
  return {
    // Vendors come first, so the people the firm pays are at the top of every picker.
    payees: await db.select({ id: contacts.id, label: contacts.displayName, isVendor: contacts.isVendor }).from(contacts).where(eq(contacts.archived, false)).orderBy(desc(contacts.isVendor), asc(contacts.displayName)).limit(10000),
    matters: (await db.select({ id: matters.id, number: matters.number, title: matters.title, client: contacts.displayName })
      .from(matters).innerJoin(contacts, eq(contacts.id, matters.clientId)).orderBy(desc(matters.openedOn)).limit(5000))
      .map(m => ({ id: m.id, label: `${m.number} ${m.title} (${m.client})` }))
  }
}

/**
 * What each payee was paid in a calendar year, for 1099s. Payments from the
 * bank account and payments by card are kept apart: card payments are
 * reported to the IRS by the card company, not by the firm.
 */
export async function payeeTotals(db: Db | Tx, year: number) {
  const from = `${year}-01-01`
  const to = `${year}-12-31`
  // Money entered straight from a bank line with a payee, plus payments of that vendor's bills.
  const rows = [...await db.execute<{ id: string, name: string, vendor1099: boolean, address: string | null, bank: string, card: string, count: number }>(sql`
    select c.id, c.display_name as name, c.vendor_1099 as "vendor1099", c.address,
      coalesce(sum(x.cents) filter (where x.kind = 'checking'), 0)::text as bank,
      coalesce(sum(x.cents) filter (where x.kind = 'credit_card'), 0)::text as card,
      count(*)::int as count
    from (
      select t.payee_id as contact_id, ba.kind, -t.amount_cents as cents
      from bank_transactions t join bank_accounts ba on ba.id = t.bank_account_id
      where t.status = 'posted' and t.payee_id is not null and t.posted_on >= ${from} and t.posted_on <= ${to}
      union all
      select b.vendor_id, ba.kind, p.amount_cents
      from bill_payments p join bills b on b.id = p.bill_id join bank_accounts ba on ba.id = p.bank_account_id
      where p.paid_on >= ${from} and p.paid_on <= ${to}
    ) x
    join contacts c on c.id = x.contact_id
    group by c.id
    order by c.vendor_1099 desc, sum(x.cents) desc, c.display_name`)]
  return rows.map(r => ({ id: r.id, name: r.name, vendor1099: r.vendor1099, address: r.address, bankCents: Number(r.bank), cardCents: Number(r.card), count: r.count }))
}

/** Bill payments found for a withdrawal or card charge are recorded, entered in the books and tied to the bank line in one step. */
export async function payBillsFromBank(tx: Tx, id: string, input: { bills: { billId: string, amountCents: number, settle?: boolean }[] }, userId: string | null) {
  const { row, account } = await lockTxn(tx, id)
  mustBeNew(row)
  if (account.kind === 'trust') throw ledgerFail(409, 'Firm bills are never paid from the trust account.')
  if (row.amountCents >= 0) throw ledgerFail(400, 'Only money going out can pay a bill.')
  if (new Set(input.bills.map(b => b.billId)).size !== input.bills.length) throw ledgerFail(400, 'The same bill was chosen twice.')
  if (input.bills.reduce((n, b) => n + b.amountCents, 0) !== -row.amountCents) throw ledgerFail(400, 'The bill amounts do not add up to the transaction.')
  const entryIds: string[] = []
  const paid: { billId: string, amountCents: number, paymentId: string, vendorId: string }[] = []
  const paymentGroup = input.bills.length > 1 ? randomUUID() : null
  for (const part of input.bills) {
    const done = await payBill(tx, part.billId, { paidOn: row.postedOn, amountCents: part.amountCents, bankAccountId: account.id, reference: row.checkNumber ?? null, paymentGroup, settle: part.settle }, userId, id)
    entryIds.push(done.journalEntryId)
    paid.push({ billId: part.billId, amountCents: part.amountCents, paymentId: done.payment.id, vendorId: done.bill.vendorId })
  }
  const bankSide = await tx.select({ id: journalLines.id }).from(journalLines)
    .where(and(inArray(journalLines.entryId, entryIds), eq(journalLines.accountId, account.ledgerAccountId)))
  if (bankSide.length !== entryIds.length) throw ledgerFail(500, 'The payment entries did not reach the bank account, so nothing was saved.')
  await tx.insert(bankMatches).values(bankSide.map(l => ({ bankTransactionId: id, journalLineId: l.id })))
  const vendors = [...new Set(paid.map(p => p.vendorId))]
  const [after] = await tx.update(bankTransactions)
    .set({ status: 'matched', payeeId: vendors.length === 1 ? vendors[0]! : row.payeeId, updatedAt: new Date() })
    .where(eq(bankTransactions.id, id)).returning()
  return { row: after!, paid }
}

export async function openInvoices(db: Db | Tx): Promise<OpenInvoice[]> {
  const rows = await db.select({
    id: invoices.id, number: invoices.number, client: contacts.displayName, matter: matters.title, issuedOn: invoices.issuedOn,
    balanceCents: sql<number>`${invoices.totalCents} - ${invoices.paidCents}`.mapWith(Number)
  }).from(invoices)
    .innerJoin(contacts, eq(contacts.id, invoices.clientId))
    .innerJoin(matters, eq(matters.id, invoices.matterId))
    .where(and(eq(invoices.status, 'issued'), sql`${invoices.totalCents} > ${invoices.paidCents}`))
    .orderBy(asc(invoices.issuedOn), asc(invoices.number))
    .limit(5000)
  return rows
}

/**
 * A deposit that pays one or more invoices not yet marked paid: records each
 * payment on its invoice, enters it in the books, and ties the deposit to
 * those entries, all in one step. The parts must add up to the deposit.
 */
export async function payInvoicesFromBank(tx: Tx, id: string, input: { invoices: { invoiceId: string, amountCents: number, writeOffCents?: number | null }[], method: 'check' | 'ach' | 'card' | 'wire' | 'other', reference?: string | null, writeOffReason?: string | null }, userId: string | null) {
  const { row, account } = await lockTxn(tx, id)
  mustBeNew(row)
  if (account.kind !== 'checking') throw ledgerFail(400, 'Invoice payments are received in the operating account.')
  if (row.amountCents <= 0) throw ledgerFail(400, 'Only money coming in can pay an invoice.')
  if (new Set(input.invoices.map(i => i.invoiceId)).size !== input.invoices.length) throw ledgerFail(400, 'The same invoice was chosen twice.')
  if (input.invoices.reduce((n, i) => n + i.amountCents, 0) !== row.amountCents) throw ledgerFail(400, 'The invoice amounts do not add up to the deposit.')
  const entryIds: string[] = []
  const paid: { invoiceId: string, number: string | null, amountCents: number, paymentId: string }[] = []
  const writtenOff: { invoiceId: string, number: string | null, creditId: string, amountCents: number }[] = []
  for (const part of input.invoices) {
    const inv = await lockInvoice(tx, part.invoiceId, 'open')
    if (part.amountCents > inv.totalCents - inv.paidCents) throw ledgerFail(400, `That is more than the balance due on invoice ${inv.number ?? ''}.`)
    if (part.writeOffCents && part.amountCents + part.writeOffCents !== inv.totalCents - inv.paidCents) {
      throw ledgerFail(400, `The amount written off on invoice ${inv.number ?? ''} must be what is left owing after this payment.`)
    }
    const journalEntryId = await postPaymentEntry(tx, {
      invoiceId: inv.id, date: row.postedOn, amountCents: part.amountCents, label: `invoice ${inv.number ?? ''}`.trim(), matterId: inv.matterId, clientId: inv.clientId
    }, userId)
    const [payment] = await tx.insert(payments).values({
      invoiceId: inv.id, receivedOn: row.postedOn, amountCents: part.amountCents, method: input.method, reference: input.reference ?? row.checkNumber ?? null,
      notes: `From bank deposit: ${row.description}`.slice(0, 1000), journalEntryId, bankTransactionId: id, createdBy: userId
    }).returning({ id: payments.id })
    await recalcInvoice(tx, inv.id)
    entryIds.push(journalEntryId)
    paid.push({ invoiceId: inv.id, number: inv.number, amountCents: part.amountCents, paymentId: payment!.id })
    // The client paid short and the rest is forgiven. Cash basis: nothing goes in the books for money that never came.
    if (part.writeOffCents) {
      const { credit } = await writeOffInvoice(tx, inv.id, {
        amountCents: part.writeOffCents, date: row.postedOn, bankTransactionId: id,
        reason: input.writeOffReason?.trim() || 'Paid short; the difference was written off'
      }, userId)
      writtenOff.push({ invoiceId: inv.id, number: inv.number, creditId: credit.id, amountCents: part.writeOffCents })
    }
  }
  const bankSide = await tx.select({ id: journalLines.id }).from(journalLines)
    .where(and(inArray(journalLines.entryId, entryIds), eq(journalLines.accountId, account.ledgerAccountId)))
  if (bankSide.length !== entryIds.length) throw ledgerFail(500, 'The payment entries did not reach the operating account, so nothing was saved.')
  await tx.insert(bankMatches).values(bankSide.map(l => ({ bankTransactionId: id, journalLineId: l.id })))
  const [after] = await tx.update(bankTransactions).set({ status: 'matched', updatedAt: new Date() }).where(eq(bankTransactions.id, id)).returning()
  return { row: after!, paid, writtenOff }
}
