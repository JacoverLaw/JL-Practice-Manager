import { and, desc, eq, gte, lte, sql } from 'drizzle-orm'
import { canAccess, type Role } from '#shared/roles'
import { addDays, monthStart, weekStart, type WidgetId } from '#shared/dashboard'
import { notionKey, type NotionTask } from '#shared/notion'
import { contacts, matterStatuses, matters, timeEntries, trustReconciliations } from '../db/schema'
import { receivablesAging } from './aging'
import { profitAndLoss } from './accounting'
import { listBankAccounts } from './bank'
import { unbilledByMatter } from './billing'
import { openBills } from './bills'
import { feedForBank } from './plaid'
import { trustBalances } from './trust'
import { listDrafts } from './timeCapture'
import { loadGoogle } from './google'
import { loadNotion, notionApi, openTasks, type NotionApi } from './notion'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type Q = Db | Tx

/**
 * What each dashboard widget shows. Every function reads only; none posts or
 * changes anything. Money is in cents. `today` is the firm's local day.
 */

const lastDayOfMonth = (first: string) => addDays(monthStart(addDays(first, 40)), -1)

/** The firm's operating account, with what the bank says (when the feed is tied) and what the books say. */
async function operating(db: Q) {
  const accounts = await listBankAccounts(db)
  const op = accounts.find(a => a.kind === 'checking')
  if (!op) return null
  const feed = (await feedForBank(db))[op.id]
  return { ...op, bankCents: feed?.currentCents ?? null }
}

export async function keyNumbers(db: Q, role: Role, today: string) {
  const out: {
    cash?: { cents: number, fromBank: boolean, monthChangeCents: number } | null
    unbilled?: { cents: number, minutes: number, matters: number }
    owed?: { cents: number, overdueCents: number }
    net?: { cents: number, lastMonthCents: number, month: string }
  } = {}
  const from = monthStart(today)
  if (canAccess(role, 'accounting')) {
    const op = await operating(db)
    if (op) {
      const [change] = await db.execute<{ c: string }>(sql`
        select coalesce(sum(l.debit_cents - l.credit_cents), 0)::text as c
        from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.account_id = ${op.ledgerAccountId} and e.date >= ${from} and e.date <= ${today}`)
      out.cash = { cents: op.bankCents ?? op.booksCents, fromBank: op.bankCents != null, monthChangeCents: Number(change?.c ?? 0) }
    }
    else out.cash = null
    const prev = monthStart(today, 1)
    const [now, before] = await Promise.all([
      profitAndLoss(db, { from, to: today }),
      profitAndLoss(db, { from: prev, to: addDays(from, -1) })
    ])
    out.net = { cents: now.netCents, lastMonthCents: before.netCents, month: from }
  }
  if (canAccess(role, 'billing')) {
    const rows = await unbilledByMatter(db)
    out.unbilled = { cents: rows.reduce((n, r) => n + r.totalCents, 0), minutes: rows.reduce((n, r) => n + r.minutes, 0), matters: rows.length }
  }
  if (canAccess(role, 'reports')) {
    const aging = await receivablesAging(db, today)
    out.owed = { cents: aging.owedCents, overdueCents: aging.owedCents - aging.buckets.current }
  }
  return out
}

export async function unbilledWidget(db: Q) {
  const rows = await unbilledByMatter(db)
  const top = rows.slice(0, 5)
  const rest = rows.slice(5)
  const oldest = rows.map(r => r.oldest).filter((d): d is string => !!d).sort()[0] ?? null
  return {
    totalCents: rows.reduce((n, r) => n + r.totalCents, 0),
    matters: top.map(r => ({ matterId: r.matterId, number: r.number, title: r.title, clientName: r.clientName, cents: r.totalCents, minutes: r.minutes, draftId: r.draftId })),
    more: { count: rest.length, cents: rest.reduce((n, r) => n + r.totalCents, 0) },
    oldest
  }
}

/** Draft time from Gmail and Calendar over the last 30 days that is waiting for review. */
export async function captureWidget(db: Q, today: string) {
  const { secrets } = await loadGoogle(db)
  const { drafts } = await listDrafts(db, { from: addDays(today, -30), to: today })
  return {
    connected: !!secrets?.refreshToken,
    count: drafts.length,
    minutes: drafts.reduce((n, d) => n + d.minutes, 0),
    recent: [...drafts].sort((a, b) => b.workedOn.localeCompare(a.workedOn)).slice(0, 3).map(d => ({ key: d.key, workedOn: d.workedOn, description: d.description, minutes: d.minutes }))
  }
}

/** Overdue invoices, latest first by how late they are, then those due in the next two weeks. */
export async function invoicesWidget(db: Q, today: string) {
  const aging = await receivablesAging(db, today)
  const items = aging.groups.flatMap(g => g.items.map(i => ({ id: i.id, number: i.number, client: g.name, clientId: g.id, matter: i.matter ?? '', dueOn: i.dueOn, daysLate: i.daysLate, owedCents: i.owedCents })))
  const overdue = items.filter(i => i.daysLate > 0).sort((a, b) => b.daysLate - a.daysLate)
  const soon = items.filter(i => i.daysLate <= 0 && i.dueOn <= addDays(today, 14)).sort((a, b) => a.dueOn.localeCompare(b.dueOn))
  return {
    rows: [...overdue, ...soon].slice(0, 8),
    overdueCount: overdue.length,
    overdueCents: overdue.reduce((n, i) => n + i.owedCents, 0),
    more: Math.max(0, overdue.length + soon.length - 8)
  }
}

export async function agingWidget(db: Q, today: string) {
  const aging = await receivablesAging(db, today)
  return { owedCents: aging.owedCents, buckets: aging.buckets, clients: aging.groups.length }
}

/** Money in and out for each of the last six months (this one to date), and this month's largest costs. */
export async function plWidget(db: Q, today: string) {
  const months = []
  for (let back = 5; back >= 0; back--) {
    const from = monthStart(today, back)
    const to = back === 0 ? today : lastDayOfMonth(from)
    const pl = await profitAndLoss(db, { from, to })
    months.push({ month: from, incomeCents: pl.incomeCents, expenseCents: pl.expenseCents, netCents: pl.netCents, expenses: pl.expenses })
  }
  const current = months[months.length - 1]!
  const costs = [...current.expenses].sort((a, b) => b.balanceCents - a.balanceCents)
  const top = costs.slice(0, 4).map(a => ({ id: a.id, name: a.name, cents: a.balanceCents }))
  const rest = costs.slice(4).reduce((n, a) => n + a.balanceCents, 0)
  return {
    months: months.map(({ expenses: _e, ...m }) => m),
    costs: rest ? [...top, { id: 'rest', name: 'Everything else', cents: rest }] : top
  }
}

/** Each bank account's balance, and the operating account's balance in the books over the last 90 days. */
export async function cashWidget(db: Q, today: string) {
  const [accounts, feed] = await Promise.all([listBankAccounts(db), feedForBank(db)])
  const rows = accounts.map((a) => {
    const f = feed[a.id]
    return { id: a.id, name: a.name, kind: a.kind, booksCents: a.booksCents, bankCents: f?.currentCents ?? null, balanceAt: f?.balanceAt ? new Date(f.balanceAt).toISOString() : null, syncedAt: f?.lastSyncedAt ? new Date(f.lastSyncedAt).toISOString() : null }
  })
  const op = accounts.find(a => a.kind === 'checking')
  let trend: { day: string, cents: number }[] = []
  if (op) {
    const from = addDays(today, -89)
    const [opening] = await db.execute<{ c: string }>(sql`
      select coalesce(sum(l.debit_cents - l.credit_cents), 0)::text as c
      from journal_lines l join journal_entries e on e.id = l.entry_id
      where l.account_id = ${op.ledgerAccountId} and e.date < ${from}`)
    const daily = await db.execute<{ day: string, c: string }>(sql`
      select e.date::text as day, sum(l.debit_cents - l.credit_cents)::text as c
      from journal_lines l join journal_entries e on e.id = l.entry_id
      where l.account_id = ${op.ledgerAccountId} and e.date >= ${from} and e.date <= ${today}
      group by e.date`)
    const byDay = new Map([...daily].map(r => [r.day, Number(r.c)]))
    let running = Number(opening?.c ?? 0)
    for (let d = from; d <= today; d = addDays(d, 1)) {
      running += byDay.get(d) ?? 0
      trend.push({ day: d, cents: running })
    }
    if (trend.every(t => t.cents === 0)) trend = []
  }
  const syncedAt = rows.map(r => r.syncedAt).filter((s): s is string => !!s).sort().pop() ?? null
  return { accounts: rows, trend, syncedAt }
}

export async function bankWidget(db: Q) {
  const accounts = await listBankAccounts(db)
  const [stats] = await db.execute<{ oldest: string | null, suggested: string }>(sql`
    select min(posted_on)::text as oldest, count(*) filter (where suggested_account_id is not null)::text as suggested
    from bank_transactions where status = 'new'`)
  return {
    waiting: accounts.reduce((n, a) => n + a.toReview, 0),
    oldest: stats?.oldest ?? null,
    suggested: Number(stats?.suggested ?? 0),
    accounts: accounts.filter(a => a.toReview > 0).map(a => ({ id: a.id, name: a.name, kind: a.kind, waiting: a.toReview }))
  }
}

export async function billsWidget(db: Q, today: string) {
  const open = await openBills(db)
  return {
    totalCents: open.reduce((n, b) => n + b.balanceCents, 0),
    count: open.length,
    rows: open.slice(0, 5).map(b => {
      const due = b.dueOn ?? b.billedOn
      return { id: b.id, vendor: b.vendor, number: b.number, dueOn: due, late: due < today, balanceCents: b.balanceCents, markedPaidOn: b.markedPaidOn }
    })
  }
}

export async function trustWidget(db: Q) {
  const balances = (await trustBalances(db)).filter(b => b.balanceCents !== 0)
  const byClient = new Map<string, { clientId: string, clientName: string, cents: number }>()
  for (const b of balances) {
    const c = byClient.get(b.clientId) ?? { clientId: b.clientId, clientName: b.clientName, cents: 0 }
    c.cents += b.balanceCents
    byClient.set(b.clientId, c)
  }
  const [last] = await db.select({ statementDate: trustReconciliations.statementDate, completedAt: trustReconciliations.completedAt })
    .from(trustReconciliations).where(eq(trustReconciliations.status, 'completed'))
    .orderBy(desc(trustReconciliations.statementDate)).limit(1)
  return {
    totalCents: balances.reduce((n, b) => n + b.balanceCents, 0),
    clients: [...byClient.values()].sort((a, b) => b.cents - a.cents).slice(0, 6),
    clientCount: byClient.size,
    lastReconciled: last?.statementDate ?? null
  }
}

/** Time worked Monday to Sunday of this week, all billable time, by day. */
export async function hoursWidget(db: Q, today: string) {
  const from = weekStart(today)
  const to = addDays(from, 6)
  const rows = await db.select({
    day: timeEntries.workedOn,
    minutes: sql<number>`sum(${timeEntries.minutes})::int`,
    cents: sql<number>`sum(round(${timeEntries.minutes} * coalesce(${timeEntries.rateCents}, 0) / 60.0))::bigint`.mapWith(Number)
  }).from(timeEntries)
    .where(and(eq(timeEntries.billable, true), gte(timeEntries.workedOn, from), lte(timeEntries.workedOn, to)))
    .groupBy(timeEntries.workedOn)
  const byDay = new Map(rows.map(r => [r.day, r]))
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(from, i)
    return { day, minutes: byDay.get(day)?.minutes ?? 0 }
  })
  return { from, to, days, minutes: rows.reduce((n, r) => n + r.minutes, 0), cents: rows.reduce((n, r) => n + r.cents, 0) }
}

/** Open matters with the latest activity: opened, or time logged on them. */
export async function mattersWidget(db: Q) {
  const last = sql<string>`greatest(${matters.createdAt}, coalesce((select max(te.created_at) from time_entries te where te.matter_id = ${matters.id}), ${matters.createdAt}))`
  const rows = await db.select({ id: matters.id, number: matters.number, title: matters.title, clientName: contacts.displayName, last: sql<string>`(${last})::text` })
    .from(matters)
    .innerJoin(contacts, eq(contacts.id, matters.clientId))
    .innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
    .where(eq(matterStatuses.isClosed, false))
    .orderBy(desc(last)).limit(6)
  return { rows: rows.map(r => ({ ...r, last: new Date(r.last).toISOString() })) }
}

/**
 * Open Notion tasks that are overdue or due within the next `days` days, each
 * with the matter whose tag it carries. Problems reading Notion come back as
 * words so the rest of the dashboard still shows.
 */
export async function notionTasksWidget(db: Q, today: string, opts: { api?: NotionApi, days?: number } = {}) {
  const notion = await loadNotion(db)
  if (!notion.token || !notion.settings.tasksId) return { connected: false, problem: null, rows: [], more: 0 }
  let tasks: NotionTask[]
  try {
    tasks = await openTasks(opts.api ?? notionApi(notion.token), notion.settings.tasksId)
  }
  catch (e: any) {
    return { connected: true, problem: String(e?.statusMessage || e?.message || 'Notion could not be read'), rows: [], more: 0 }
  }
  const tagged = await db.select({ id: matters.id, title: matters.title, notionTag: matters.notionTag, notionName: matters.notionName })
    .from(matters).where(sql`${matters.notionTag} is not null or ${matters.notionName} is not null`)
  const byTag = new Map<string, { id: string, title: string }>()
  for (const m of tagged) {
    const tag = m.notionTag ?? m.notionName
    if (tag && !byTag.has(notionKey(tag))) byTag.set(notionKey(tag), { id: m.id, title: m.title })
  }
  const until = addDays(today, opts.days ?? 7)
  const due = tasks.filter(t => t.due && t.due.slice(0, 10) <= until)
    .sort((a, b) => a.due!.localeCompare(b.due!))
  return {
    connected: true,
    problem: null,
    rows: due.slice(0, 8).map((t) => {
      const day = t.due!.slice(0, 10)
      const matter = t.tags.map(x => byTag.get(notionKey(x))).find(Boolean) ?? null
      return { id: t.id, name: t.name, due: day, overdue: day < today, url: t.url, tags: t.tags, matter }
    }),
    more: Math.max(0, due.length - 8)
  }
}

const LOADERS = {
  numbers: (db: Q, role: Role, today: string) => keyNumbers(db, role, today),
  unbilled: (db: Q) => unbilledWidget(db),
  capture: (db: Q, _r: Role, today: string) => captureWidget(db, today),
  invoices: (db: Q, _r: Role, today: string) => invoicesWidget(db, today),
  aging: (db: Q, _r: Role, today: string) => agingWidget(db, today),
  pl: (db: Q, _r: Role, today: string) => plWidget(db, today),
  cash: (db: Q, _r: Role, today: string) => cashWidget(db, today),
  bank: (db: Q) => bankWidget(db),
  bills: (db: Q, _r: Role, today: string) => billsWidget(db, today),
  trust: (db: Q) => trustWidget(db),
  hours: (db: Q, _r: Role, today: string) => hoursWidget(db, today),
  matters: (db: Q) => mattersWidget(db)
} satisfies Partial<Record<WidgetId, (db: Q, role: Role, today: string) => Promise<unknown>>>

export type DashboardWidgets = { -readonly [K in keyof typeof LOADERS]?: Awaited<ReturnType<typeof LOADERS[K]>> }

/** Runs the loaders for the given widgets side by side. The caller has already left out those the role may not see. */
export async function dashboardData(db: Q, role: Role, ids: WidgetId[], today: string): Promise<DashboardWidgets> {
  const out: Record<string, unknown> = {}
  await Promise.all(ids.map(async (id) => {
    if (id in LOADERS) out[id] = await LOADERS[id as keyof typeof LOADERS](db, role, today)
  }))
  return out as DashboardWidgets
}
