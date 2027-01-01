import { createHmac } from 'node:crypto'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'
import type { Role } from '#shared/roles'

type Db = ReturnType<typeof import('./db').createDb>

/**
 * "Ask your books" lets Claude write its own SELECT queries. They never run
 * as the app's database user. They run as a separate login role per app role
 * that can read only the views below, in a schema of their own named `ask`:
 * no base table, no password hash, no stored secret, no write of any kind.
 *
 * The views are rebuilt every time the server starts (and dropped before
 * migrations run, so a migration that changes a column a view reads never
 * trips over them). Change a view here; there is no migration to write.
 *
 * `money` views are what the accountant may see (the Accounting and Reports
 * areas); `practice` views are the owner's only.
 */
export interface AskView {
  name: string
  scope: 'money' | 'practice'
  /** What a row is, for Claude. */
  about: string
  /** column: meaning, for Claude. Must list every column the SELECT returns, in order. */
  columns: Record<string, string>
  select: string
}

const usd = (cents: string) => `round((${cents})::numeric / 100, 2)`

export const ASK_VIEWS: AskView[] = [
  // ── Money: the books ──────────────────────────────────────────────────
  {
    name: 'accounts',
    scope: 'money',
    about: 'The chart of accounts.',
    columns: { code: 'account number, e.g. 6100', name: 'account name', type: 'asset | liability | equity | income | expense', archived: 'no longer used' },
    select: `select code, name, type::text, archived from public.ledger_accounts`
  },
  {
    name: 'ledger_lines',
    scope: 'money',
    about: 'Every line of every journal entry in the books (cash basis). Sum amount_usd by account for a P&L or balance figure. A mistake is undone by a reversing entry, so sums are right as they stand; leave out is_reversal and is_reversed rows only when listing entries.',
    columns: {
      entry_id: 'the journal entry',
      date: 'entry date',
      memo: 'entry memo (often the bank description, vendor or client)',
      source: 'what made it: manual | bank | payment | bill | payroll | trust',
      is_reversal: 'this entry undoes an earlier one',
      is_reversed: 'a later entry undoes this one',
      account_code: 'account number',
      account_name: 'account name',
      account_type: 'asset | liability | equity | income | expense',
      debit_usd: 'debit in dollars (0 if a credit)',
      credit_usd: 'credit in dollars (0 if a debit)',
      amount_usd: 'signed so a normal balance is positive: debit minus credit on asset and expense accounts, credit minus debit on the others. Spending on an expense account and income on an income account both come out positive',
      matter_number: 'matter the line is tagged with, if any',
      client_name: 'client the line is tagged with, if any'
    },
    select: `select je.id, je.date, je.memo, je.source, je.reverses_id is not null,
        exists (select 1 from public.journal_entries r where r.reverses_id = je.id),
        la.code, la.name, la.type::text,
        ${usd('jl.debit_cents')}, ${usd('jl.credit_cents')},
        ${usd(`case when la.type in ('asset', 'expense') then jl.debit_cents - jl.credit_cents else jl.credit_cents - jl.debit_cents end`)},
        m.number, c.display_name
      from public.journal_lines jl
      join public.journal_entries je on je.id = jl.entry_id
      join public.ledger_accounts la on la.id = jl.account_id
      left join public.matters m on m.id = jl.matter_id
      left join public.contacts c on c.id = jl.client_id`
  },
  {
    name: 'bank_lines',
    scope: 'money',
    about: 'Lines from the bank and card feeds (Chase operating, Chase card, Chase IOLTA, Wise), as the bank reports them, and what was done with each.',
    columns: {
      id: 'the bank line',
      bank_account: 'which account, by name',
      account_kind: 'checking | credit_card | trust',
      posted_on: 'date the bank posted it',
      description: 'the bank\'s description, e.g. "USPTO FEE 123"',
      amount_usd: 'negative is money out (a payment or card charge), positive is money in',
      check_number: 'check number, if any',
      status: 'new (not yet reviewed) | posted (entered in the books) | matched (tied to an entry already in the books) | ignored',
      category: 'for posted lines: the books account(s) it was entered to, e.g. "6750 Client costs paid"',
      payee: 'who was paid or who paid, if set',
      note: 'a note typed on the line'
    },
    select: `select bt.id, ba.name, ba.kind, bt.posted_on, bt.description, ${usd('bt.amount_cents')}, bt.check_number, bt.status,
        (select string_agg(distinct la.code || ' ' || la.name, ', ')
           from public.journal_lines jl join public.ledger_accounts la on la.id = jl.account_id
          where jl.entry_id = bt.journal_entry_id and jl.account_id <> ba.ledger_account_id),
        p.display_name, bt.note
      from public.bank_transactions bt
      join public.bank_accounts ba on ba.id = bt.bank_account_id
      left join public.contacts p on p.id = bt.payee_id`
  },
  {
    name: 'vendors',
    scope: 'money',
    about: 'People and companies the firm buys from.',
    columns: { id: 'the vendor', name: 'vendor name', gets_1099: 'should get a 1099 if paid enough in a year', archived: 'no longer used' },
    select: `select id, display_name, vendor_1099, archived from public.contacts where is_vendor`
  },
  {
    name: 'bills',
    scope: 'money',
    about: 'Vendor bills (accounts payable). Cash basis: a bill reaches the books only when paid.',
    columns: {
      id: 'the bill', vendor: 'vendor name', vendor_invoice_number: 'the vendor\'s own number', billed_on: 'bill date', due_on: 'due date',
      memo: 'memo', total_usd: 'bill total', paid_usd: 'paid so far', balance_usd: 'still owed (0 if void)', status: 'open | paid | void'
    },
    select: `select b.id, v.display_name, b.number, b.billed_on, b.due_on, b.memo, ${usd('b.total_cents')}, ${usd('b.paid_cents')},
        ${usd(`case when b.status = 'void' then 0 else b.total_cents - b.paid_cents end`)}, b.status
      from public.bills b join public.contacts v on v.id = b.vendor_id`
  },
  {
    name: 'bill_lines',
    scope: 'money',
    about: 'What each vendor bill was for.',
    columns: {
      bill_id: 'the bill', vendor: 'vendor name', billed_on: 'bill date', bill_status: 'open | paid | void', account_code: 'books account',
      account_name: 'books account name', description: 'line description', amount_usd: 'line amount', matter_number: 'matter it was for, if any (a cost passed to that client)'
    },
    select: `select bl.bill_id, v.display_name, b.billed_on, b.status, la.code, la.name, bl.description, ${usd('bl.amount_cents')}, m.number
      from public.bill_lines bl
      join public.bills b on b.id = bl.bill_id
      join public.contacts v on v.id = b.vendor_id
      join public.ledger_accounts la on la.id = bl.account_id
      left join public.matters m on m.id = bl.matter_id`
  },
  {
    name: 'bill_payments',
    scope: 'money',
    about: 'Payments made toward vendor bills.',
    columns: {
      bill_id: 'the bill', vendor: 'vendor name', paid_on: 'payment date', amount_usd: 'amount paid toward the bill', fee_usd: 'bank or service fee for sending it',
      method: 'ach | same_day_ach | wire | intl_wire | check | card | zelle | other', paid_from: 'bank account name, null if paid personally', paid_personally: 'the owner paid it and is owed it back', reference: 'reference'
    },
    select: `select bp.bill_id, v.display_name, bp.paid_on, ${usd('bp.amount_cents')}, ${usd('bp.fee_cents')}, bp.method, ba.name, bp.paid_personally, bp.reference
      from public.bill_payments bp
      join public.bills b on b.id = bp.bill_id
      join public.contacts v on v.id = b.vendor_id
      left join public.bank_accounts ba on ba.id = bp.bank_account_id`
  },
  {
    name: 'invoices',
    scope: 'money',
    about: 'Client invoices. Drafts have no number. Invoices copied from Clio have from_clio true.',
    columns: {
      id: 'the invoice', number: 'invoice number (null for a draft)', status: 'draft | issued (unpaid or part paid) | paid | void', issued_on: 'issue date', due_on: 'due date',
      matter_number: 'matter number', matter_title: 'matter title', client_name: 'client', subtotal_usd: 'before discount', discount_usd: 'discount',
      total_usd: 'total after discount and later credits', paid_usd: 'received so far', credited_usd: 'written off or credited after issue',
      balance_usd: 'still owed (0 for drafts and void)', from_clio: 'copied from Clio'
    },
    select: `select i.id, i.number, i.status::text, i.issued_on, i.due_on, m.number, m.title, c.display_name,
        ${usd('i.subtotal_cents')}, ${usd('i.discount_cents')}, ${usd('i.total_cents')}, ${usd('i.paid_cents')}, ${usd('i.credited_cents')},
        ${usd(`case when i.status in ('issued', 'paid') then greatest(i.total_cents - i.paid_cents, 0) else 0 end`)}, i.clio_id is not null
      from public.invoices i
      join public.matters m on m.id = i.matter_id
      join public.contacts c on c.id = i.client_id`
  },
  {
    name: 'invoice_payments',
    scope: 'money',
    about: 'Money received from clients against invoices.',
    columns: {
      invoice_id: 'the invoice', invoice_number: 'invoice number', client_name: 'client', matter_number: 'matter number', received_on: 'date received',
      amount_usd: 'amount', method: 'check | ach | card | wire | trust | other', reference: 'reference', from_clio: 'copied from Clio (not in this app\'s books)'
    },
    select: `select p.invoice_id, i.number, c.display_name, m.number, p.received_on, ${usd('p.amount_cents')}, p.method::text, p.reference, p.from_clio or p.clio_id is not null
      from public.payments p
      join public.invoices i on i.id = p.invoice_id
      join public.matters m on m.id = i.matter_id
      join public.contacts c on c.id = i.client_id`
  },
  {
    name: 'invoice_credits',
    scope: 'money',
    about: 'Amounts taken off issued invoices that were not money received: write-offs and credit notes.',
    columns: { invoice_id: 'the invoice', invoice_number: 'invoice number', client_name: 'client', credited_on: 'date', amount_usd: 'amount', reason: 'reason' },
    select: `select ic.invoice_id, i.number, c.display_name, ic.credited_on, ${usd('ic.amount_cents')}, ic.reason
      from public.invoice_credits ic
      join public.invoices i on i.id = ic.invoice_id
      join public.contacts c on c.id = i.client_id`
  },
  {
    name: 'payroll_runs',
    scope: 'money',
    about: 'Payroll runs (from Gusto). Leave out status void.',
    columns: {
      check_date: 'pay date', debit_date: 'date the money left the bank', period_start: 'pay period start', period_end: 'pay period end',
      gross_usd: 'gross wages', employee_taxes_usd: 'taxes withheld from pay', deductions_usd: 'other deductions from pay', reimbursements_usd: 'reimbursements paid',
      net_pay_usd: 'net pay', employer_taxes_usd: 'employer payroll taxes', employer_contributions_usd: 'employer benefit or retirement contributions',
      status: 'posted | void', provider: 'gusto | manual'
    },
    select: `select check_date, debit_date, period_start, period_end, ${usd('gross_cents')}, ${usd('employee_taxes_cents')}, ${usd('deductions_cents')},
        ${usd('reimbursements_cents')}, ${usd('net_pay_cents')}, ${usd('employer_taxes_cents')}, ${usd('employer_contributions_cents')}, status, provider
      from public.payroll_runs`
  },
  {
    name: 'payroll_lines',
    scope: 'money',
    about: 'Each person\'s pay in a payroll run.',
    columns: {
      check_date: 'pay date', run_status: 'posted | void', employee_name: 'employee', wage_account: 'books account for the wages', gross_usd: 'gross', employee_taxes_usd: 'withheld taxes',
      deductions_usd: 'deductions', reimbursements_usd: 'reimbursements', net_pay_usd: 'net pay', employer_taxes_usd: 'employer taxes', employer_contributions_usd: 'employer contributions'
    },
    select: `select r.check_date, r.status, l.employee_name, la.code || ' ' || la.name, ${usd('l.gross_cents')}, ${usd('l.employee_taxes_cents')}, ${usd('l.deductions_cents')},
        ${usd('l.reimbursements_cents')}, ${usd('l.net_pay_cents')}, ${usd('l.employer_taxes_cents')}, ${usd('l.employer_contributions_cents')}
      from public.payroll_run_lines l
      join public.payroll_runs r on r.id = l.run_id
      join public.ledger_accounts la on la.id = l.wage_account_id`
  },

  // ── Practice: the owner only ──────────────────────────────────────────
  {
    name: 'contacts',
    scope: 'practice',
    about: 'Clients, vendors and other people and companies.',
    columns: {
      id: 'the contact', name: 'display name', type: 'person | company', company: 'for a person, the company they belong to', email: 'email', phone: 'phone',
      is_vendor: 'the firm buys from them', matter_count: 'how many matters they are the client on', archived: 'archived', created_on: 'date added'
    },
    select: `select c.id, c.display_name, c.type::text, co.display_name, c.email, c.phone, c.is_vendor,
        (select count(*) from public.matters m where m.client_id = c.id)::int, c.archived, c.created_at::date
      from public.contacts c left join public.contacts co on co.id = c.company_id`
  },
  {
    name: 'matters',
    scope: 'practice',
    about: 'Client matters (cases).',
    columns: {
      id: 'the matter', number: 'matter number', title: 'title, often the mark and the work, e.g. "ACME word mark application"', client_name: 'client', status: 'status name',
      is_closed: 'status counts as closed', practice_area: 'practice area', billing_mode: 'hourly | flat_fee | mixed', hourly_rate_usd: 'hourly rate in force (the matter\'s own, else its client\'s, else the firm\'s standard)', flat_fee_usd: 'flat fee',
      client_reference: 'client\'s own reference', package: 'flat-fee package it was opened from', tags: 'tags, comma separated', opened_on: 'opened', closed_on: 'closed'
    },
    select: `select m.id, m.number, m.title, c.display_name, s.name, s.is_closed, m.practice_area, m.billing_mode::text,
        ${usd(`case when m.billing_mode <> 'flat_fee' then coalesce(m.hourly_rate_cents, c.hourly_rate_cents, (select (value->>'cents')::int from public.app_settings where key = 'standard_rate')) end`)}, ${usd('m.flat_fee_cents')}, m.client_reference, t.name,
        (select string_agg(tg.name, ', ' order by tg.name) from public.matter_tags mt join public.tags tg on tg.id = mt.tag_id where mt.matter_id = m.id),
        m.opened_on, m.closed_on
      from public.matters m
      join public.contacts c on c.id = m.client_id
      join public.matter_statuses s on s.id = m.status_id
      left join public.matter_templates t on t.id = m.template_id`
  },
  {
    name: 'time_entries',
    scope: 'practice',
    about: 'Time recorded on matters.',
    columns: {
      worked_on: 'date worked', matter_number: 'matter number', matter_title: 'matter title', client_name: 'client', person: 'who did the work', hours: 'hours',
      description: 'what was done', billable: 'billable', rate_usd: 'hourly rate used', value_usd: 'hours times rate (0 if not billable)',
      state: 'unbilled | billed | written_off', invoice_number: 'invoice it is on, if any'
    },
    select: `select te.worked_on, m.number, m.title, c.display_name, u.name, round(te.minutes::numeric / 60, 2), te.description, te.billable,
        ${usd('coalesce(te.rate_cents, m.hourly_rate_cents)')},
        ${usd('case when te.billable then te.minutes * coalesce(te.rate_cents, m.hourly_rate_cents, 0) / 60.0 else 0 end')},
        case when te.written_off then 'written_off' when te.invoice_id is not null or te.billed_in_clio then 'billed' else 'unbilled' end,
        i.number
      from public.time_entries te
      join public.matters m on m.id = te.matter_id
      join public.contacts c on c.id = m.client_id
      join public.users u on u.id = te.user_id
      left join public.invoices i on i.id = te.invoice_id`
  },
  {
    name: 'client_costs',
    scope: 'practice',
    about: 'Expenses put on matters to bill the client (filing fees, foreign associates, searches, couriers).',
    columns: {
      incurred_on: 'date', matter_number: 'matter number', matter_title: 'matter title', client_name: 'client', amount_usd: 'amount', description: 'description',
      category: 'category', kind: 'hard (paid out to a third party) | soft (charged by the firm)', billable: 'billable', vendor: 'vendor, if known',
      state: 'unbilled | billed | written_off', invoice_number: 'invoice it is on, if any'
    },
    select: `select e.incurred_on, m.number, m.title, c.display_name, ${usd('e.amount_cents')}, e.description, e.category, e.kind::text, e.billable, v.display_name,
        case when e.written_off then 'written_off' when e.invoice_id is not null or e.billed_in_clio then 'billed' else 'unbilled' end,
        i.number
      from public.expenses e
      join public.matters m on m.id = e.matter_id
      join public.contacts c on c.id = m.client_id
      left join public.contacts v on v.id = e.vendor_id
      left join public.invoices i on i.id = e.invoice_id`
  },
  {
    name: 'trust_transactions',
    scope: 'practice',
    about: 'Money in and out of the trust (IOLTA) account by client matter. A matter\'s trust balance is the sum of amount_usd.',
    columns: {
      date: 'date', matter_number: 'matter number', client_name: 'client', kind: 'deposit | disbursement | invoice_payment | reversal',
      amount_usd: 'positive is money in, negative is money out', party: 'who paid in or was paid', method: 'method', reference: 'reference', memo: 'memo'
    },
    select: `select t.date, m.number, c.display_name, t.kind::text, ${usd('t.amount_cents')}, t.party, t.method, t.reference, t.memo
      from public.trust_transactions t
      join public.matters m on m.id = t.matter_id
      join public.contacts c on c.id = t.client_id`
  }
]

/** The database login each app role's questions run as. */
export const ASK_DB_ROLES: Record<Role, string> = { owner: 'jlpm_ask_owner', accountant: 'jlpm_ask_accountant' }

export function viewsFor(role: Role) {
  return ASK_VIEWS.filter(v => v.scope === 'money' || role === 'owner')
}

/** The reader's password: derived from the app's secrets key, so nothing more has to be stored or configured. */
export function askPassword(role: Role) {
  const key = process.env.NUXT_SECRETS_KEY
  if (!key) throw new Error('NUXT_SECRETS_KEY is not set')
  return createHmac('sha256', key).update(`jlpm-ask-books:${role}`).digest('hex')
}

/** Called before migrations, so no view stands in the way of a column change. */
export async function dropAskSchema(db: Db) {
  await db.execute(sql`drop schema if exists ask cascade`)
}

/**
 * Builds the `ask` schema and its two reader logins. Needs the app's database
 * user to be able to create roles (it is the Postgres superuser on the Mini).
 */
export async function setupAskSchema(db: Db) {
  await db.transaction(async (tx) => {
    // Two servers starting at once must not race each other here.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('jlpm-ask-schema'))`)
    await tx.execute(sql`drop schema if exists ask cascade`)
    await tx.execute(sql`create schema ask`)
    await tx.execute(sql`revoke all on schema ask from public`)
    for (const v of ASK_VIEWS) {
      const cols = Object.keys(v.columns).join(', ')
      await tx.execute(sql.raw(`create view ask.${v.name} (${cols}) as ${v.select}`))
    }
    for (const [role, login] of Object.entries(ASK_DB_ROLES) as [Role, string][]) {
      const exists = await tx.execute(sql`select 1 from pg_roles where rolname = ${login}`)
      if (!exists.length) await tx.execute(sql.raw(`create role ${login} login`))
      // The password is hex from an HMAC, so it is safe to put in the statement.
      await tx.execute(sql.raw(`alter role ${login} with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 4 password '${askPassword(role)}'`))
      await tx.execute(sql.raw(`alter role ${login} set default_transaction_read_only = on`))
      await tx.execute(sql.raw(`alter role ${login} set statement_timeout = '15s'`))
      await tx.execute(sql.raw(`alter role ${login} set search_path = ask`))
      await tx.execute(sql.raw(`alter role ${login} set temp_buffers = '1MB'`))
      await tx.execute(sql.raw(`grant usage on schema ask to ${login}`))
      for (const v of viewsFor(role)) await tx.execute(sql.raw(`grant select on ask.${v.name} to ${login}`))
    }
  })
}

const readers = new Map<string, ReturnType<typeof postgres>>()

/** A small connection pool logged in as the role's reader. */
export function askReader(role: Role, databaseUrl: string) {
  const key = `${role}:${databaseUrl}`
  let client = readers.get(key)
  if (!client) {
    const u = new URL(databaseUrl)
    u.username = ASK_DB_ROLES[role]
    u.password = askPassword(role)
    client = postgres(u.toString(), { max: 2, idle_timeout: 60, onnotice: () => {} })
    readers.set(key, client)
  }
  return client
}

export async function closeAskReaders() {
  await Promise.all([...readers.values()].map(c => c.end()))
  readers.clear()
}

export const ASK_MAX_ROWS = 200

export interface QueryResult {
  columns: string[]
  rows: unknown[][]
  rowCount: number
  truncated: boolean
}

/**
 * Runs one SELECT as the reader, read only, with a time limit and a row cap.
 * The reader's grants are what keep it safe; the rest just keeps Claude to
 * one SELECT so its mistakes come back as clear errors.
 */
export async function runAskQuery(reader: ReturnType<typeof postgres>, query: string): Promise<QueryResult> {
  const q = query.trim().replace(/;\s*$/, '')
  if (!q) throw new Error('The query is empty.')
  if (q.includes(';')) throw new Error('Send one SELECT statement, with no semicolons.')
  if (!/^(select|with|values|table)\b/i.test(q)) throw new Error('Only SELECT queries can be run.')
  const rows = await reader.begin('read only', async (tx) => {
    // The wrapper keeps this to a single read: Postgres refuses a data-changing WITH inside a subquery.
    return await tx.unsafe(`select * from (\n${q}\n) as answer limit ${ASK_MAX_ROWS + 1}`, [], { simple: false } as never)
  }) as unknown as postgres.RowList<Record<string, unknown>[]>
  const columns = rows.columns?.map(c => c.name) ?? Object.keys(rows[0] ?? {})
  const list = [...rows].slice(0, ASK_MAX_ROWS).map(r => Object.values(r).map(normalise))
  return { columns, rows: list, rowCount: list.length, truncated: rows.length > ASK_MAX_ROWS }
}

function normalise(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  if (typeof v === 'bigint') return Number(v)
  if (typeof v === 'string' && v.length > 300) return v.slice(0, 300) + '…'
  return v
}

/** The views a role can use, written out for Claude. */
export function describeViews(role: Role) {
  return viewsFor(role).map(v => [
    `ask.${v.name}: ${v.about}`,
    ...Object.entries(v.columns).map(([c, d]) => `  - ${c}: ${d}`)
  ].join('\n')).join('\n\n')
}
