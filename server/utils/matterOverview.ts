import { sql } from 'drizzle-orm'
import type { ActivityKind } from '#shared/practice'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Where a matter stands in money, for the cards at the top of its page. */
export interface MatterMoney {
  /** Ready to bill: not yet on any invoice. */
  unbilled: { minutes: number, timeCents: number, expenseCents: number, flatFeeCents: number, totalCents: number, oldest: string | null }
  drafts: { count: number, totalCents: number, latestId: string | null }
  outstanding: { count: number, cents: number, overdueCount: number, overdueCents: number, oldestDue: string | null }
  trustCents: number
  /** Everything recorded, billed or not. */
  time: { minutes: number, billableMinutes: number, billableCents: number, nonBillableMinutes: number, nonBillableCents: number, lastWorked: string | null }
  expenses: { count: number, totalCents: number, billableCents: number }
  /** Invoices issued (void ones left out) and what has come in against them. */
  billed: { count: number, cents: number, collectedCents: number, lastInvoiced: string | null, lastPaid: string | null }
}

type Row = Record<string, string | number | boolean | null>
const n = (v: unknown) => Number(v ?? 0)
const s = (v: unknown) => v == null ? null : String(v)

/**
 * One query for all of a matter's money figures. "Unbilled" follows the same
 * rules as the billing screen, so the two always agree.
 */
export async function matterMoney(db: Db | Tx, matterId: string, today: string): Promise<MatterMoney | null> {
  const [r] = [...await db.execute<Row>(sql`
    select m.billing_mode, m.flat_fee_cents, m.clio_id,
      t.*, e.*, i.*,
      (select coalesce(sum(tt.amount_cents), 0) from trust_transactions tt where tt.matter_id = m.id) as trust_cents,
      (select max(p.received_on)::text from payments p join invoices pi on pi.id = p.invoice_id where pi.matter_id = m.id) as last_paid,
      exists (select 1 from invoice_lines l join invoices li on li.id = l.invoice_id
              where li.matter_id = m.id and li.status <> 'void' and l.kind = 'flat_fee') as flat_billed
    from matters m
    left join lateral (
      select
        coalesce(sum(te.minutes), 0) as minutes,
        coalesce(sum(te.minutes) filter (where te.billable), 0) as billable_minutes,
        coalesce(sum(round(te.minutes * coalesce(te.rate_cents, 0) / 60.0)) filter (where te.billable), 0) as billable_cents,
        coalesce(sum(te.minutes) filter (where not te.billable), 0) as non_minutes,
        coalesce(sum(round(te.minutes * coalesce(te.rate_cents, 0) / 60.0)) filter (where not te.billable), 0) as non_cents,
        coalesce(sum(te.minutes) filter (where ${sql.raw(UNBILLED_TIME)}), 0) as unbilled_minutes,
        coalesce(sum(round(te.minutes * coalesce(te.rate_cents, 0) / 60.0)) filter (where ${sql.raw(UNBILLED_TIME)}), 0) as unbilled_time_cents,
        min(te.worked_on) filter (where ${sql.raw(UNBILLED_TIME)}) as oldest_time,
        max(te.worked_on)::text as last_worked
      from time_entries te where te.matter_id = m.id
    ) t on true
    left join lateral (
      select count(*) as expense_count,
        coalesce(sum(ex.amount_cents), 0) as expense_cents,
        coalesce(sum(ex.amount_cents) filter (where ex.billable), 0) as expense_billable_cents,
        coalesce(sum(ex.amount_cents) filter (where ${sql.raw(UNBILLED_EXPENSE)}), 0) as unbilled_expense_cents,
        min(ex.incurred_on) filter (where ${sql.raw(UNBILLED_EXPENSE)}) as oldest_expense
      from expenses ex where ex.matter_id = m.id
    ) e on true
    left join lateral (
      select
        count(*) filter (where inv.status = 'draft') as draft_count,
        coalesce(sum(inv.total_cents) filter (where inv.status = 'draft'), 0) as draft_cents,
        (select d.id from invoices d where d.matter_id = m.id and d.status = 'draft' order by d.created_at desc limit 1) as draft_id,
        count(*) filter (where inv.status = 'issued') as open_count,
        coalesce(sum(inv.total_cents - inv.paid_cents) filter (where inv.status = 'issued'), 0) as open_cents,
        count(*) filter (where inv.status = 'issued' and inv.due_on < ${today}) as overdue_count,
        coalesce(sum(inv.total_cents - inv.paid_cents) filter (where inv.status = 'issued' and inv.due_on < ${today}), 0) as overdue_cents,
        (min(inv.due_on) filter (where inv.status = 'issued'))::text as oldest_due,
        count(*) filter (where inv.status in ('issued', 'paid')) as billed_count,
        coalesce(sum(inv.total_cents) filter (where inv.status in ('issued', 'paid')), 0) as billed_cents,
        coalesce(sum(inv.paid_cents) filter (where inv.status in ('issued', 'paid')), 0) as collected_cents,
        (max(inv.issued_on) filter (where inv.status in ('issued', 'paid')))::text as last_invoiced
      from invoices inv where inv.matter_id = m.id
    ) i on true
    where m.id = ${matterId}
  `)]
  if (!r) return null

  const flatFeeCents = r.billing_mode !== 'hourly' && r.flat_fee_cents && r.clio_id == null && !r.flat_billed ? n(r.flat_fee_cents) : 0
  const oldest = [s(r.oldest_time), s(r.oldest_expense)].filter(Boolean).sort()[0] ?? null
  return {
    unbilled: {
      minutes: n(r.unbilled_minutes), timeCents: n(r.unbilled_time_cents), expenseCents: n(r.unbilled_expense_cents), flatFeeCents,
      totalCents: n(r.unbilled_time_cents) + n(r.unbilled_expense_cents) + flatFeeCents,
      oldest: oldest ? oldest.slice(0, 10) : null
    },
    drafts: { count: n(r.draft_count), totalCents: n(r.draft_cents), latestId: s(r.draft_id) },
    outstanding: { count: n(r.open_count), cents: n(r.open_cents), overdueCount: n(r.overdue_count), overdueCents: n(r.overdue_cents), oldestDue: s(r.oldest_due) },
    trustCents: n(r.trust_cents),
    time: {
      minutes: n(r.minutes), billableMinutes: n(r.billable_minutes), billableCents: n(r.billable_cents),
      nonBillableMinutes: n(r.non_minutes), nonBillableCents: n(r.non_cents), lastWorked: s(r.last_worked)
    },
    expenses: { count: n(r.expense_count), totalCents: n(r.expense_cents), billableCents: n(r.expense_billable_cents) },
    billed: { count: n(r.billed_count), cents: n(r.billed_cents), collectedCents: n(r.collected_cents), lastInvoiced: s(r.last_invoiced), lastPaid: s(r.last_paid) }
  }
}

// The billing screen's rules (see `unbilledByMatter`): billable, on no invoice, not billed in Clio, and never hourly time on a flat-fee matter.
const UNBILLED_TIME = `te.billable and not te.billed_in_clio and te.invoice_id is null and m.billing_mode <> 'flat_fee'`
const UNBILLED_EXPENSE = `ex.billable and not ex.billed_in_clio and ex.invoice_id is null`

export interface MatterEvent {
  kind: ActivityKind
  id: string
  /** The day it happened, YYYY-MM-DD. */
  date: string
  title: string
  detail: string | null
  cents: number | null
  minutes: number | null
  /** The invoice to open for invoice, payment and email events. */
  invoiceId: string | null
  who: string | null
}

/**
 * Everything that has happened on a matter, newest first, read from the
 * records themselves rather than the audit log so that work copied from Clio
 * shows up too.
 */
export async function matterActivity(db: Db | Tx, matterId: string, opts: { kinds?: ActivityKind[], limit: number, offset?: number }): Promise<{ rows: MatterEvent[], more: boolean }> {
  const kinds = opts.kinds?.length ? opts.kinds : null
  const zone = 'America/Chicago'
  const rows = [...await db.execute<Row>(sql`
    select * from (
      select 'time' as kind, te.id::text as id, te.worked_on::text as date, te.created_at as at,
        te.description as title, case when te.billable then null else 'Not billable' end as detail,
        case when te.billable then round(te.minutes * coalesce(te.rate_cents, 0) / 60.0)::int end as cents, te.minutes, te.invoice_id::text as invoice_id, u.name as who
      from time_entries te left join users u on u.id = te.user_id where te.matter_id = ${matterId}
      union all
      select 'expense', ex.id::text, ex.incurred_on::text, ex.created_at,
        coalesce(nullif(ex.description, ''), ex.category, 'Expense'), concat_ws(' · ', case when ex.description <> '' then ex.category end, v.display_name, case when not ex.billable then 'Not billable' end),
        ex.amount_cents, null, ex.invoice_id::text, u.name
      from expenses ex left join users u on u.id = ex.user_id left join contacts v on v.id = ex.vendor_id where ex.matter_id = ${matterId}
      union all
      select 'invoice', inv.id::text, inv.issued_on::text, inv.created_at,
        'Invoice ' || coalesce(inv.number, '') || case when inv.status = 'void' then ' (void)' else ' issued' end, case when inv.due_on is not null then 'Due ' || to_char(inv.due_on, 'Mon FMDD, YYYY') end,
        inv.total_cents, null, inv.id::text, u.name
      from invoices inv left join users u on u.id = inv.created_by where inv.matter_id = ${matterId} and inv.issued_on is not null
      union all
      select 'payment', p.id::text, p.received_on::text, p.created_at,
        'Payment received on invoice ' || coalesce(inv.number, ''), concat_ws(' · ', initcap(p.method::text), p.reference),
        p.amount_cents, null, inv.id::text, u.name
      from payments p join invoices inv on inv.id = p.invoice_id left join users u on u.id = p.created_by where inv.matter_id = ${matterId}
      union all
      select 'trust', tt.id::text, tt.date::text, tt.created_at,
        case tt.kind when 'deposit' then 'Trust deposit' when 'disbursement' then 'Trust disbursement' when 'invoice_payment' then 'Trust funds applied to an invoice' else 'Trust entry reversed' end,
        concat_ws(' · ', nullif(tt.party, ''), nullif(tt.memo, '')),
        tt.amount_cents::int, null, tt.invoice_id::text, u.name
      from trust_transactions tt left join users u on u.id = tt.created_by where tt.matter_id = ${matterId}
      union all
      select 'email', el.id::text, (el.at at time zone ${zone})::date::text, el.at,
        case el.kind when 'reminder' then 'Reminder emailed' else 'Invoice emailed' end || ' to ' || el.to_addresses, el.subject,
        null, null, el.invoice_id::text, u.name
      from email_log el join invoices inv on inv.id = el.invoice_id left join users u on u.id = el.sent_by where inv.matter_id = ${matterId} and el.status = 'sent'
      union all
      select 'note', mn.id::text, mn.noted_on::text, mn.created_at,
        coalesce(nullif(mn.subject, ''), 'Note'), mn.body, null, null, null, u.name
      from matter_notes mn left join users u on u.id = mn.user_id where mn.matter_id = ${matterId}
      union all
      select 'matter', m.id::text || '-opened', m.opened_on::text, m.created_at, 'Matter opened', null, null, null, null, null
      from matters m where m.id = ${matterId}
      union all
      select 'matter', m.id::text || '-closed', m.closed_on::text, m.updated_at, 'Matter closed', null, null, null, null, null
      from matters m where m.id = ${matterId} and m.closed_on is not null
    ) x
    where ${kinds ? sql`x.kind in ${kinds}` : sql`true`}
    order by x.date desc, x.at desc, x.id
    limit ${opts.limit + 1} offset ${opts.offset ?? 0}
  `)]
  return {
    more: rows.length > opts.limit,
    rows: rows.slice(0, opts.limit).map(r => ({
      kind: r.kind as ActivityKind, id: String(r.id), date: String(r.date), title: String(r.title ?? ''), detail: s(r.detail) || null,
      cents: r.cents == null ? null : n(r.cents), minutes: r.minutes == null ? null : n(r.minutes), invoiceId: s(r.invoice_id), who: s(r.who)
    }))
  }
}
