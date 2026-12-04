/**
 * Check against Clio: the same totals worked out twice, once from what Clio
 * sends and once from what is stored here, so a difference shows up as a
 * number rather than a feeling. It reads only; nothing is changed on either side.
 *
 * The Clio side is added up straight from Clio's records, not from the import's
 * plan, so anything the import skipped or got wrong shows as a difference.
 */
import { and, eq, isNull, sql } from 'drizzle-orm'
import { contacts, expenses, invoices, matters, payments, timeEntries } from '../db/schema'
import type { ClioData } from './clioImport'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export type CheckUnit = 'count' | 'cents' | 'minutes'
export interface CheckRow { key: string, label: string, unit: CheckUnit, clio: number, app: number, hint?: string }
export interface CheckYear { year: string, billed: [number, number], collected: [number, number] | null, minutes: [number, number], expenses: [number, number] }
export interface CheckDifference { name: string, clio: number, app: number }
export interface ClioCheck {
  at: string
  rows: CheckRow[]
  years: CheckYear[]
  /** Clients whose unpaid balance differs. */
  owing: { same: number, differ: CheckDifference[] }
  /** Matters whose unbilled time and expenses differ. */
  unbilled: { same: number, differ: CheckDifference[] }
  /** Issued invoices in Clio that are not here. */
  missingInvoices: { number: string, client: string, totalCents: number, state: string }[]
  /** Things Clio would not send, which make some lines unreliable. */
  notes: string[]
  matches: boolean
}

const NOT_ISSUED = new Set(['draft', 'awaiting_approval', 'pending_approval', 'deleted'])
const cents = (v: unknown) => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}
const yearOf = (v: unknown) => typeof v === 'string' && /^\d{4}-/.test(v) ? v.slice(0, 4) : null
const add = <K>(m: Map<K, number>, k: K, n: number) => m.set(k, (m.get(k) ?? 0) + n)

export async function checkAgainstClio(db: Db | Tx, data: ClioData): Promise<ClioCheck> {
  const writtenOff = new Set(data.writtenOffIds ?? [])
  const matterName = new Map(data.matters.map(m => [m.id, [m.display_number, m.description?.split('\n')[0]].filter(Boolean).join(' · ') || `Matter ${m.id}`]))

  // ── Clio's side ──────────────────────────────────────────────────────────
  const c = { time: 0, expenses: 0, unbilledTime: 0, unbilledMinutes: 0, unbilledExpenses: 0, invoices: 0, void: 0, owed: 0 }
  const cMinutes = new Map<string, number>()
  const cExpenses = new Map<string, number>()
  const cBilled = new Map<string, number>()
  const cCollected = new Map<string, number>()
  const cUnbilledBy = new Map<number, number>()
  const cOwedBy = new Map<number, number>()
  const clientName = new Map<number, string>()

  for (const a of data.activities ?? []) {
    const type = String(a.type ?? '').toLowerCase()
    const isExpense = type !== '' && !type.startsWith('time')
    const year = yearOf(a.date)
    const open = a.billed !== true && a.non_billable !== true && !writtenOff.has(a.id)
    if (isExpense) {
      const amount = cents(a.total) || cents(a.price)
      c.expenses++
      if (year) add(cExpenses, year, amount)
      if (open) {
        c.unbilledExpenses += amount
        if (a.matter?.id) add(cUnbilledBy, a.matter.id, amount)
      }
      continue
    }
    const hours = a.rounded_quantity_in_hours ?? a.quantity_in_hours ?? (typeof a.quantity === 'number' ? a.quantity / 3600 : 0)
    const minutes = Math.round((hours ?? 0) * 60)
    c.time++
    if (year) add(cMinutes, year, minutes)
    if (open) {
      const amount = a.total != null ? cents(a.total) : Math.round(minutes * cents(a.price) / 60)
      c.unbilledTime += amount
      c.unbilledMinutes += minutes
      if (a.matter?.id) add(cUnbilledBy, a.matter.id, amount)
    }
  }

  const issued = (data.bills ?? []).filter(b => !NOT_ISSUED.has(String(b.state ?? '').toLowerCase()))
  for (const b of issued) {
    const state = String(b.state ?? '').toLowerCase()
    if (state === 'void' || state === 'voided') { c.void++; continue }
    c.invoices++
    const year = yearOf(b.issued_at) ?? yearOf(b.due_at) ?? yearOf(b.updated_at)
    if (year) add(cBilled, year, cents(b.total))
    const owed = b.balance != null ? Math.max(0, cents(b.balance)) : state === 'paid' ? 0 : Math.max(0, cents(b.total) - cents(b.paid))
    c.owed += owed
    if (b.client?.id) {
      if (b.client.name) clientName.set(b.client.id, b.client.name)
      if (owed) add(cOwedBy, b.client.id, owed)
    }
  }
  const liveBills = new Set(issued.filter(b => !/^void/.test(String(b.state ?? '').toLowerCase())).map(b => b.id))
  const hasAllocations = !!data.allocations
  for (const a of data.allocations ?? []) {
    if (a.voided_at || !a.bill?.id || !liveBills.has(a.bill.id)) continue
    if (/credit/i.test(String(a.parent?.type ?? ''))) continue
    const year = yearOf(a.date)
    if (year) add(cCollected, year, cents(a.amount))
  }

  // ── This app's side ──────────────────────────────────────────────────────
  const first = <T>(rows: T[]) => rows[0]!
  const n = sql<number>`count(*)::int`
  const aContacts = (first(await db.select({ n }).from(contacts))).n
  const aMatters = (first(await db.select({ n }).from(matters))).n
  const timeAmount = sql<number>`coalesce(sum(round(${timeEntries.minutes} * coalesce(${timeEntries.rateCents}, 0) / 60.0)), 0)::int`
  const stillOpen = (t: typeof timeEntries | typeof expenses) => and(eq(t.billable, true), eq(t.billedInClio, false), eq(t.writtenOff, false), isNull(t.invoiceId))
  const aTime = (first(await db.select({ n }).from(timeEntries))).n
  const aExpenses = (first(await db.select({ n }).from(expenses))).n
  const aUnbilledTime = first(await db.select({ amount: timeAmount, minutes: sql<number>`coalesce(sum(${timeEntries.minutes}), 0)::int` }).from(timeEntries).where(stillOpen(timeEntries)))
  const aUnbilledExpenses = (first(await db.select({ amount: sql<number>`coalesce(sum(${expenses.amountCents}), 0)::int` }).from(expenses).where(stillOpen(expenses)))).amount
  const aInv = first(await db.select({
    live: sql<number>`count(*) filter (where ${invoices.status} in ('issued', 'paid'))::int`,
    void: sql<number>`count(*) filter (where ${invoices.status} = 'void')::int`,
    owed: sql<number>`coalesce(sum(${invoices.totalCents} - ${invoices.paidCents}) filter (where ${invoices.status} in ('issued', 'paid')), 0)::int`
  }).from(invoices))

  const byYear = async (rows: PromiseLike<{ year: string | null, v: number }[]>) => new Map((await rows).filter(r => r.year).map(r => [r.year!, r.v]))
  const aMinutes = await byYear(db.select({ year: sql<string>`to_char(${timeEntries.workedOn}, 'YYYY')`, v: sql<number>`sum(${timeEntries.minutes})::int` }).from(timeEntries).groupBy(sql`1`))
  const aExpenseYears = await byYear(db.select({ year: sql<string>`to_char(${expenses.incurredOn}, 'YYYY')`, v: sql<number>`sum(${expenses.amountCents})::int` }).from(expenses).groupBy(sql`1`))
  const aBilled = await byYear(db.select({ year: sql<string>`to_char(${invoices.issuedOn}, 'YYYY')`, v: sql<number>`sum(${invoices.totalCents} + ${invoices.creditedCents})::int` })
    .from(invoices).where(sql`${invoices.status} in ('issued', 'paid')`).groupBy(sql`1`))
  const aCollected = await byYear(db.select({ year: sql<string>`to_char(${payments.receivedOn}, 'YYYY')`, v: sql<number>`sum(${payments.amountCents})::int` })
    .from(payments).innerJoin(invoices, eq(invoices.id, payments.invoiceId)).where(sql`${invoices.status} in ('issued', 'paid')`).groupBy(sql`1`))

  const aOwedBy = await db.select({ clioId: contacts.clioId, id: contacts.id, name: contacts.displayName, v: sql<number>`sum(${invoices.totalCents} - ${invoices.paidCents})::int` })
    .from(invoices).innerJoin(contacts, eq(contacts.id, invoices.clientId))
    .where(sql`${invoices.status} in ('issued', 'paid')`).groupBy(contacts.id).having(sql`sum(${invoices.totalCents} - ${invoices.paidCents}) <> 0`)
  const aUnbilledBy = await db.execute<{ clio_id: number | null, id: string, name: string, v: number }>(sql`
    select m.clio_id, m.id, m.number || ' · ' || m.title as name, sum(x.v)::int as v from (
      select matter_id, round(minutes * coalesce(rate_cents, 0) / 60.0) as v from time_entries where billable and not billed_in_clio and not written_off and invoice_id is null
      union all
      select matter_id, amount_cents from expenses where billable and not billed_in_clio and not written_off and invoice_id is null
    ) x join matters m on m.id = x.matter_id group by m.id having sum(x.v) <> 0`)

  // ── Side by side ─────────────────────────────────────────────────────────
  const pair = (clioSide: Map<number, number>, appSide: { clioId: number | null, id: string, name: string, v: number }[], nameOf: (id: number) => string) => {
    const differ: CheckDifference[] = []
    let same = 0
    const seen = new Set<number>()
    for (const r of appSide) {
      const theirs = r.clioId != null ? clioSide.get(r.clioId) ?? 0 : 0
      if (r.clioId != null) seen.add(r.clioId)
      if (theirs === Number(r.v)) same++
      else differ.push({ name: r.name, clio: theirs, app: Number(r.v) })
    }
    for (const [id, v] of clioSide) if (!seen.has(id) && v) differ.push({ name: nameOf(id), clio: v, app: 0 })
    differ.sort((x, y) => Math.abs(y.clio - y.app) - Math.abs(x.clio - x.app))
    return { same, differ: differ.slice(0, 200) }
  }
  const owing = pair(cOwedBy, aOwedBy, id => clientName.get(id) ?? `Client ${id}`)
  const unbilled = pair(cUnbilledBy, [...aUnbilledBy].map(r => ({ clioId: r.clio_id == null ? null : Number(r.clio_id), id: r.id, name: r.name, v: r.v })), id => matterName.get(id) ?? `Matter ${id}`)

  const here = new Set((await db.select({ clioId: invoices.clioId }).from(invoices)).map(r => r.clioId).filter(x => x != null))
  const missingInvoices = issued.filter(b => !here.has(b.id)).map(b => ({
    number: b.number ?? `Clio-${b.id}`, client: b.client?.name ?? '', totalCents: cents(b.total), state: String(b.state ?? '')
  })).slice(0, 200)

  const rows: CheckRow[] = [
    { key: 'owed', label: 'Unpaid invoices', unit: 'cents', clio: c.owed, app: aInv.owed },
    { key: 'unbilledTime', label: 'Unbilled time', unit: 'cents', clio: c.unbilledTime, app: aUnbilledTime.amount },
    { key: 'unbilledHours', label: 'Unbilled hours', unit: 'minutes', clio: c.unbilledMinutes, app: aUnbilledTime.minutes },
    { key: 'unbilledExpenses', label: 'Unbilled expenses', unit: 'cents', clio: c.unbilledExpenses, app: aUnbilledExpenses },
    { key: 'invoices', label: 'Invoices issued', unit: 'count', clio: c.invoices, app: aInv.live },
    { key: 'void', label: 'Void invoices', unit: 'count', clio: c.void, app: aInv.void },
    { key: 'time', label: 'Time entries', unit: 'count', clio: c.time, app: aTime, hint: 'Flat fees with no time recorded are not copied as time.' },
    { key: 'expenses', label: 'Expenses', unit: 'count', clio: c.expenses, app: aExpenses },
    { key: 'matters', label: 'Matters', unit: 'count', clio: data.matters.length, app: aMatters },
    { key: 'contacts', label: 'Contacts', unit: 'count', clio: data.contacts.length, app: aContacts }
  ]

  const allYears = [...new Set([...cMinutes.keys(), ...cExpenses.keys(), ...cBilled.keys(), ...cCollected.keys(), ...aMinutes.keys(), ...aExpenseYears.keys(), ...aBilled.keys(), ...aCollected.keys()])].sort().reverse()
  const g = (m: Map<string, number>, y: string) => Number(m.get(y) ?? 0)
  const years: CheckYear[] = allYears.map(year => ({
    year,
    billed: [g(cBilled, year), g(aBilled, year)],
    collected: hasAllocations ? [g(cCollected, year), g(aCollected, year)] : null,
    minutes: [g(cMinutes, year), g(aMinutes, year)],
    expenses: [g(cExpenses, year), g(aExpenseYears, year)]
  }))

  const notes = [...data.notes]
  if (!hasAllocations) notes.push('Clio would not send individual payments, so money collected by year cannot be compared.')

  const matches = rows.every(r => r.clio === r.app)
    && years.every(y => y.billed[0] === y.billed[1] && y.minutes[0] === y.minutes[1] && y.expenses[0] === y.expenses[1] && (!y.collected || y.collected[0] === y.collected[1]))
    && !owing.differ.length && !unbilled.differ.length
  return { at: new Date().toISOString(), rows, years, owing, unbilled, missingInvoices, notes, matches }
}
