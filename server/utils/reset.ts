/**
 * "Start fresh": clears the practice and money records so one clean copy can be
 * made from Clio, and keeps everything that took setting up (users, settings,
 * templates, the chart of accounts, bank accounts and rules, connections).
 *
 * What ties a record to something outside the app is set aside by Clio id in
 * reset_carryover, and the next import puts it back: a matter's number and
 * Notion page and Drive folder, a contact's ids at Confido and BILL and its Drive folder, the payee on a bank rule,
 * and the addresses time capture has learned.
 */
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import * as s from '../db/schema'
import { putSetting } from './settings'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Typed by the owner before anything is deleted. */
export const RESET_PHRASE = 'START FRESH'

/** Emptied, in an order that never leaves a row pointing at one already gone. */
export const WIPED: [label: string, table: PgTable][] = [
  ['Time capture drafts', s.captureItems],
  ['Time capture addresses', s.captureRules],
  ['Email log', s.emailLog],
  ['Timers', s.timers],
  ['Conflict checks', s.conflictChecks],
  ['Prospects (intake)', s.intakes],
  ['Old matter notes', s.matterNotes],
  ['Matter tags', s.matterTags],
  ['Invoice recipients', s.invoiceRecipients],
  ['Matter parties', s.matterContacts],
  ['Vendor payment orders', s.vendorPaymentOrders],
  ['Payment links', s.paymentLinks],
  ['Bank matches', s.bankMatches],
  ['Invoice lines', s.invoiceLines],
  ['Vendor bill lines', s.billLines],
  ['Payments', s.payments],
  ['Write-offs and credits', s.invoiceCredits],
  ['Vendor bill payments', s.billPayments],
  ['Payroll run lines', s.payrollRunLines],
  ['Payroll runs', s.payrollRuns],
  ['Trust reconciliation items', s.trustReconciliationItems],
  ['Trust reconciliations', s.trustReconciliations],
  ['Trust entries', s.trustTransactions],
  ['Bank reconciliations', s.bankReconciliations],
  ['Bank lines', s.bankTransactions],
  ['Bank file imports', s.bankImports],
  ['Books entry lines', s.journalLines],
  ['Books entries', s.journalEntries],
  ['Time entries', s.timeEntries],
  ['Expense files', s.expenseFiles],
  ['Expenses', s.expenses],
  ['Invoices', s.invoices],
  ['Vendor bills', s.bills],
  ['Matters', s.matters],
  ['Contacts', s.contacts],
  ['Clio import history', s.clioImports]
]

/** Left exactly as they are. */
export const KEPT: PgTable[] = [
  s.users, s.auditLog, s.matterStatuses, s.tags, s.matterTemplates, s.matterCounters, s.invoiceCounters,
  s.ledgerAccounts, s.bankAccounts, s.bankRules, s.plaidItems, s.plaidAccounts, s.plaidTransactions,
  s.integrations, s.appSettings, s.emailTemplates, s.resetCarryover, s.historyPl
]

/** Rows the database refuses to delete one by one; the guard is lifted only for the reset. */
const GUARDED = ['journal_entries', 'journal_lines', 'trust_transactions', 'trust_reconciliations', 'trust_reconciliation_items']

/** The lines shown on the screen, in the order people think of them. */
const SHOWN = ['Contacts', 'Matters', 'Time entries', 'Expenses', 'Invoices', 'Payments', 'Trust entries', 'Vendor bills', 'Vendor bill payments', 'Payroll runs', 'Books entries', 'Bank lines', 'Bank reconciliations', 'Time capture drafts', 'Prospects (intake)']

const count = async (db: Db | Tx, table: PgTable, where?: ReturnType<typeof sql>) => {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(table).where(where)
  return r?.n ?? 0
}

/** What a reset would delete and what it would carry over, without changing anything. */
export async function resetPreview(db: Db | Tx) {
  const counts = new Map<string, number>()
  for (const [label, table] of WIPED) counts.set(label, await count(db, table))
  return {
    phrase: RESET_PHRASE,
    deletes: SHOWN.map(label => ({ label, count: counts.get(label) ?? 0 })),
    total: [...counts.values()].reduce((a, b) => a + b, 0),
    /** Not in Clio, so the next import cannot bring them back. */
    notInClio: {
      contacts: await count(db, s.contacts, sql`${s.contacts.clioId} is null`),
      matters: await count(db, s.matters, sql`${s.matters.clioId} is null`),
      mattersWithNotion: await count(db, s.matters, sql`${s.matters.clioId} is null and ${s.matters.notionPageId} is not null`),
      time: await count(db, s.timeEntries, sql`${s.timeEntries.clioId} is null`),
      expenses: await count(db, s.expenses, sql`${s.expenses.clioId} is null`),
      invoices: await count(db, s.invoices, sql`${s.invoices.clioId} is null`)
    },
    carried: {
      matters: await count(db, s.matters, sql`${s.matters.clioId} is not null`),
      notionPages: await count(db, s.matters, sql`${s.matters.clioId} is not null and ${s.matters.notionPageId} is not null`)
    },
    feedAccounts: await count(db, s.plaidAccounts, sql`${s.plaidAccounts.bankAccountId} is not null`)
  }
}

export interface ResetOptions {
  /** Bank feed lines come back from this day on. Null leaves each account's start date alone. */
  bankFeedStartsOn: string | null
}

/** Deletes the practice and money records. Run inside one transaction: it all happens or none of it does. */
export async function startFresh(tx: Tx, opts: ResetOptions) {
  // Set aside what the next import puts back.
  const carry: { kind: string, clioId: number, data: unknown }[] = []
  for (const m of await tx.select().from(s.matters).where(isNotNull(s.matters.clioId))) {
    carry.push({ kind: 'matter', clioId: m.clioId!, data: { number: m.number, notionName: m.notionName, notionPageId: m.notionPageId, notionTag: m.notionTag, driveFolderId: m.driveFolderId } })
  }
  for (const c of await tx.select().from(s.contacts).where(isNotNull(s.contacts.clioId))) {
    if (!c.isVendor && !c.vendor1099 && !c.confidoClientId && !c.billVendorId && !c.driveFolderId) continue
    carry.push({ kind: 'contact', clioId: c.clioId!, data: { isVendor: c.isVendor, vendor1099: c.vendor1099, confidoClientId: c.confidoClientId, billVendorId: c.billVendorId, driveFolderId: c.driveFolderId } })
  }
  const rulePayees = new Map<number, string[]>()
  for (const r of await tx.select({ id: s.bankRules.id, clioId: s.contacts.clioId }).from(s.bankRules).innerJoin(s.contacts, eq(s.contacts.id, s.bankRules.payeeId)).where(isNotNull(s.contacts.clioId))) {
    rulePayees.set(r.clioId!, [...(rulePayees.get(r.clioId!) ?? []), r.id])
  }
  for (const [clioId, ruleIds] of rulePayees) carry.push({ kind: 'bank_rule_payee', clioId, data: { ruleIds } })
  const learned = new Map<number, string[]>()
  for (const r of await tx.select({ email: s.captureRules.email, clioId: s.matters.clioId }).from(s.captureRules).innerJoin(s.matters, eq(s.matters.id, s.captureRules.matterId)).where(isNotNull(s.matters.clioId))) {
    learned.set(r.clioId!, [...(learned.get(r.clioId!) ?? []), r.email])
  }
  for (const [clioId, emails] of learned) carry.push({ kind: 'capture_rule', clioId, data: { emails } })

  // An earlier reset's rows are replaced: the records here now are the ones that count.
  await tx.delete(s.resetCarryover)
  for (let i = 0; i < carry.length; i += 500) await tx.insert(s.resetCarryover).values(carry.slice(i, i + 500))

  const deleted: Record<string, number> = {}
  for (const t of GUARDED) await tx.execute(sql.raw(`alter table "${t}" disable trigger user`))
  try {
    for (const [label, table] of WIPED) {
      const rows = await tx.delete(table).returning({ x: sql`1` })
      deleted[label] = rows.length
    }
  }
  finally {
    for (const t of GUARDED) await tx.execute(sql.raw(`alter table "${t}" enable trigger user`))
  }

  // The books are empty, so nothing is closed any more.
  await putSetting(tx, 'books', { lockedThrough: null })
  // What the bank has already sent stays; lines are made again from the chosen day.
  if (opts.bankFeedStartsOn) {
    await tx.update(s.plaidAccounts).set({ startsOn: opts.bankFeedStartsOn }).where(isNotNull(s.plaidAccounts.bankAccountId))
  }
  return { deleted, carried: carry.length }
}

/** Takes what was set aside for these Clio ids, so each is used once. */
export async function takeCarried<T>(tx: Tx, kind: string, clioIds: number[]): Promise<Map<number, T>> {
  const out = new Map<number, T>()
  for (let i = 0; i < clioIds.length; i += 500) {
    const rows = await tx.delete(s.resetCarryover)
      .where(and(eq(s.resetCarryover.kind, kind), inArray(s.resetCarryover.clioId, clioIds.slice(i, i + 500))))
      .returning()
    for (const r of rows) out.set(r.clioId, r.data as T)
  }
  return out
}

export interface CarriedMatter { number: string, notionName: string | null, notionPageId: string | null, notionTag: string | null, driveFolderId?: string | null }
export interface CarriedContact { isVendor: boolean, vendor1099: boolean, confidoClientId: string | null, billVendorId: string | null, driveFolderId?: string | null }
