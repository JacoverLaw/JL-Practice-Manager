/**
 * Switching off Clio: where each step of the move stands, and the two small
 * actions that belong to it (invoice numbering, and turning the Clio copy off).
 * The other steps use what the app already has: the copy from Clio, the check
 * against Clio, opening balances and closing the books.
 */
import { desc, eq, inArray, sql } from 'drizzle-orm'
import { clioImports, invoices, journalEntries, journalLines, ledgerAccounts, trustTransactions } from '../db/schema'
import { peekNextInvoiceNumber, setNextInvoiceNumber } from './billing'
import { firmToday, ledgerFail, lockedThrough } from './ledger'
import { getSetting, putSetting } from './settings'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** The first day the firm works in this app alone, and the last day of Clio's books. */
export const CUTOVER_DAY = '2027-01-01'
export const LAST_CLIO_DAY = '2026-12-31'

interface ImportSwitch { off: boolean, at?: string }

export async function clioImportOff(db: Db | Tx): Promise<boolean> {
  return (await getSetting<ImportSwitch>(db, 'clio_import'))?.off === true
}

/** Refuses a copy from Clio once it has been switched off, so old Clio data cannot overwrite work done here. */
export async function mustAllowClioImport(db: Db | Tx) {
  if (await clioImportOff(db)) throw ledgerFail(409, 'Copying from Clio is switched off. Turn it back on under Settings > Switch off Clio.')
}

export async function setClioImportOff(tx: Tx, off: boolean) {
  await putSetting(tx, 'clio_import', { off, at: new Date().toISOString() } satisfies ImportSwitch)
}

/** The highest invoice number that came from Clio, when its numbers are plain numbers. */
async function highestClioInvoice(db: Db | Tx): Promise<number | null> {
  const [row] = await db.select({ max: sql<string | null>`max(${invoices.number}::bigint) filter (where ${invoices.number} ~ '^[0-9]+$' and ${invoices.clioId} is not null)` }).from(invoices)
  return row?.max == null ? null : Number(row.max)
}

export async function cutoverStatus(db: Db | Tx) {
  const today = firmToday()
  const [lastImport] = await db.select({ at: clioImports.at }).from(clioImports).orderBy(desc(clioImports.at)).limit(1)
  const highest = await highestClioInvoice(db)
  const next = await peekNextInvoiceNumber(db)
  const [opening] = await db.select({ date: journalEntries.date })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.accountId))
    .where(inArray(ledgerAccounts.systemKey, ['opening_balances', 'retained_earnings']))
    .orderBy(journalEntries.date).limit(1)
  const [early] = await db.select({ n: sql<number>`count(*)::int` }).from(journalEntries).where(sql`${journalEntries.date} < ${CUTOVER_DAY}`)
  const [trust] = await db.select({
    cents: sql<number>`coalesce(sum(${trustTransactions.amountCents}), 0)::bigint`.mapWith(Number),
    matters: sql<number>`count(distinct ${trustTransactions.matterId})::int`
  }).from(trustTransactions)
  const lock = await lockedThrough(db)
  const importOff = await clioImportOff(db)
  const lastImportDay = lastImport ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(lastImport.at) : null

  return {
    today,
    cutoverDay: CUTOVER_DAY,
    lastClioDay: LAST_CLIO_DAY,
    /** True once the last day in Clio is over, so the final steps can be taken. */
    started: today >= CUTOVER_DAY,
    lastImport: { at: lastImport?.at ?? null, done: lastImportDay != null && lastImportDay >= CUTOVER_DAY },
    invoiceNumber: { highestClio: highest, next, done: highest == null || next > highest },
    trust: { cents: trust?.cents ?? 0, matters: trust?.matters ?? 0 },
    opening: { date: opening?.date ?? null, done: !!opening, entriesBefore: early?.n ?? 0 },
    lock: { through: lock, done: lock != null && lock >= LAST_CLIO_DAY },
    importOff
  }
}
export type CutoverStatus = Awaited<ReturnType<typeof cutoverStatus>>

/** Makes the next invoice follow Clio's highest. Does nothing when numbering is already past it. */
export async function continueInvoiceNumbers(tx: Tx) {
  const highest = await highestClioInvoice(tx)
  if (highest == null) return await peekNextInvoiceNumber(tx)
  if (await peekNextInvoiceNumber(tx) <= highest) await setNextInvoiceNumber(tx, highest + 1)
  return await peekNextInvoiceNumber(tx)
}
