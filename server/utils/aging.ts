import { sql } from 'drizzle-orm'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Who owes the firm, and whom the firm owes, on a given day, by how late it
 * is. The books are kept on cash basis, so neither amount is in the ledger:
 * both are worked out from the invoices and bills themselves.
 */

export const AGING_BUCKETS = [
  { key: 'current', label: 'Not yet due' },
  { key: 'd1to30', label: '1-30 days' },
  { key: 'd31to60', label: '31-60 days' },
  { key: 'd61to90', label: '61-90 days' },
  { key: 'over90', label: 'Over 90 days' }
] as const
export type AgingBucket = typeof AGING_BUCKETS[number]['key']
export type BucketTotals = Record<AgingBucket, number>

const emptyBuckets = (): BucketTotals => ({ current: 0, d1to30: 0, d31to60: 0, d61to90: 0, over90: 0 })

const dayNumber = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000

/** Days past the due date on `asOf`; zero or less is not yet due. */
export const daysPastDue = (dueOn: string, asOf: string) => dayNumber(asOf) - dayNumber(dueOn)

export function bucketFor(daysLate: number): AgingBucket {
  if (daysLate <= 0) return 'current'
  if (daysLate <= 30) return 'd1to30'
  if (daysLate <= 60) return 'd31to60'
  if (daysLate <= 90) return 'd61to90'
  return 'over90'
}

export interface AgingItem {
  id: string
  /** The invoice number, or the vendor's own number on a bill. */
  number: string | null
  date: string
  dueOn: string
  daysLate: number
  bucket: AgingBucket
  owedCents: number
  /** The matter, on an invoice. */
  matter?: string
  /** On a bill: someone said it was paid, and its bank or card line has not arrived yet. */
  markedPaidOn?: string | null
}

export interface AgingGroup {
  id: string
  name: string
  items: AgingItem[]
  buckets: BucketTotals
  owedCents: number
}

function group(rows: (AgingItem & { partyId: string, partyName: string })[]) {
  const byParty = new Map<string, AgingGroup>()
  const totals = emptyBuckets()
  for (const { partyId, partyName, ...item } of rows) {
    let g = byParty.get(partyId)
    if (!g) byParty.set(partyId, g = { id: partyId, name: partyName, items: [], buckets: emptyBuckets(), owedCents: 0 })
    g.items.push(item)
    g.buckets[item.bucket] += item.owedCents
    g.owedCents += item.owedCents
    totals[item.bucket] += item.owedCents
  }
  const groups = [...byParty.values()].sort((a, b) => b.owedCents - a.owedCents || a.name.localeCompare(b.name))
  return { groups, buckets: totals, owedCents: groups.reduce((n, g) => n + g.owedCents, 0), count: rows.length }
}

/**
 * Issued invoices with a balance at the end of `asOf`. Payments received
 * after that day, and write-offs or credits dated after it, are added back;
 * drafts and voided invoices are left out. An invoice with no due date is due
 * on the day it was issued.
 */
export async function receivablesAging(db: Db | Tx, asOf: string) {
  const rows = await db.execute<{ id: string, number: string | null, issued_on: string, due_on: string | null, client_id: string, client: string, matter: string, owed: string }>(sql`
    select * from (
      select i.id, i.number, i.issued_on::text as issued_on, i.due_on::text as due_on, i.client_id, c.display_name as client,
        m.number || ' ' || m.title as matter,
        (i.total_cents
          + coalesce((select sum(ic.amount_cents) from invoice_credits ic where ic.invoice_id = i.id and ic.credited_on > ${asOf}), 0)
          - coalesce((select sum(p.amount_cents) from payments p where p.invoice_id = i.id and p.received_on <= ${asOf}), 0))::text as owed
      from invoices i
      join contacts c on c.id = i.client_id
      join matters m on m.id = i.matter_id
      where i.status in ('issued', 'paid') and i.issued_on is not null and i.issued_on <= ${asOf}
    ) x where x.owed::bigint > 0
    order by x.issued_on, x.number`)
  const items = [...rows].map((r) => {
    const dueOn = r.due_on ?? r.issued_on
    const daysLate = daysPastDue(dueOn, asOf)
    return { id: r.id, number: r.number, date: r.issued_on, dueOn, daysLate, bucket: bucketFor(daysLate), owedCents: Number(r.owed), matter: r.matter, partyId: r.client_id, partyName: r.client }
  })
  return { asOf, ...group(items) }
}

/**
 * Bills entered before the end of `asOf` that were not fully paid by then.
 * Voided bills are left out. A bill with no due date is due on its own date.
 */
export async function payablesAging(db: Db | Tx, asOf: string) {
  const rows = await db.execute<{ id: string, number: string | null, billed_on: string, due_on: string | null, vendor_id: string, vendor: string, marked_paid_on: string | null, owed: string }>(sql`
    select * from (
      select b.id, b.number, b.billed_on::text as billed_on, b.due_on::text as due_on, b.vendor_id, c.display_name as vendor,
        b.marked_paid_on::text as marked_paid_on,
        (b.total_cents - coalesce((select sum(p.amount_cents) from bill_payments p where p.bill_id = b.id and p.paid_on <= ${asOf}), 0))::text as owed
      from bills b
      join contacts c on c.id = b.vendor_id
      where b.status <> 'void' and b.billed_on <= ${asOf}
    ) x where x.owed::bigint > 0
    order by x.billed_on, x.number`)
  const items = [...rows].map((r) => {
    const dueOn = r.due_on ?? r.billed_on
    const daysLate = daysPastDue(dueOn, asOf)
    return { id: r.id, number: r.number, date: r.billed_on, dueOn, daysLate, bucket: bucketFor(daysLate), owedCents: Number(r.owed), markedPaidOn: r.marked_paid_on, partyId: r.vendor_id, partyName: r.vendor }
  })
  return { asOf, ...group(items) }
}

export type Aging = Awaited<ReturnType<typeof receivablesAging>>
