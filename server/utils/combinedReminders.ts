import { and, asc, eq, sql } from 'drizzle-orm'
import { fillTemplate, parseAddresses, type InvoiceSettings } from '#shared/invoiceSettings'
import { formatCents } from '#shared/practice'
import { contacts, invoices, matters } from '../db/schema'
import { loadInvoice } from './billing'
import { invoiceListLine, mergeValues, recipientsFor } from './invoiceEmail'
import { loadRecipientList, splitRecipients } from './invoiceRecipients'

type Db = ReturnType<typeof import('./db').createDb>

export interface OutstandingInvoice {
  id: string
  number: string | null
  matterId: string
  matterTitle: string
  issuedOn: string | null
  dueOn: string | null
  totalCents: number
  balanceCents: number
  sentAt: string | null
  remindedAt: string | null
  reminders: number
}
export interface OutstandingClient {
  clientId: string
  clientName: string
  /** Who reminders go to: the client's recipients, else the client's own address. */
  email: string | null
  cc: string | null
  balanceCents: number
  invoices: OutstandingInvoice[]
}

/** Every issued invoice with a balance, grouped by client, oldest due date first. */
export async function outstandingByClient(db: Db): Promise<OutstandingClient[]> {
  const rows = await db.select({
    id: invoices.id,
    number: invoices.number,
    clientId: invoices.clientId,
    clientName: contacts.displayName,
    email: contacts.email,
    matterId: invoices.matterId,
    matterTitle: matters.title,
    issuedOn: invoices.issuedOn,
    dueOn: invoices.dueOn,
    totalCents: invoices.totalCents,
    paidCents: invoices.paidCents,
    sentAt: sql<string | null>`(select max(e.at) from email_log e where e.invoice_id = ${invoices.id} and e.status = 'sent' and e.kind = 'invoice')`,
    remindedAt: sql<string | null>`(select max(e.at) from email_log e where e.invoice_id = ${invoices.id} and e.status = 'sent' and e.kind = 'reminder')`,
    reminders: sql<number>`(select count(*)::int from email_log e where e.invoice_id = ${invoices.id} and e.status = 'sent' and e.kind = 'reminder')`
  }).from(invoices)
    .innerJoin(matters, eq(matters.id, invoices.matterId))
    .innerJoin(contacts, eq(contacts.id, invoices.clientId))
    .where(and(eq(invoices.status, 'issued'), sql`${invoices.totalCents} > ${invoices.paidCents}`))
    .orderBy(asc(contacts.displayName), asc(invoices.dueOn), asc(invoices.number))

  const byClient = new Map<string, OutstandingClient>()
  for (const r of rows) {
    const c = byClient.get(r.clientId) ?? { clientId: r.clientId, clientName: r.clientName, email: r.email, cc: null as string | null, balanceCents: 0, invoices: [] }
    const balanceCents = r.totalCents - r.paidCents
    c.balanceCents += balanceCents
    c.invoices.push({
      id: r.id, number: r.number, matterId: r.matterId, matterTitle: r.matterTitle, issuedOn: r.issuedOn, dueOn: r.dueOn,
      totalCents: r.totalCents, balanceCents, sentAt: r.sentAt, remindedAt: r.remindedAt, reminders: r.reminders
    })
    byClient.set(r.clientId, c)
  }
  // Show who the client's reminders go to: their list, when they have one.
  for (const c of byClient.values()) {
    const list = splitRecipients(await loadRecipientList(db, { clientId: c.clientId }))
    if (list.to.length) Object.assign(c, { email: list.to.join(', '), cc: list.cc.join(', ') || null })
  }
  return [...byClient.values()]
}

export interface CombinedPlan {
  /** Tells apart two messages to the same client. */
  key: string
  clientId: string
  clientName: string
  to: string
  cc: string
  subject: string
  body: string
  invoices: { id: string, number: string | null, matterTitle: string, balanceCents: number }[]
  totalCents: number
  /** Why this client will not be emailed, when they will not. */
  problem: string | null
}

const longDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' })
const day = (d: string | null | undefined) => d ? longDay.format(new Date(`${d}T00:00:00Z`)) : ''
const unique = (xs: string[]) => [...new Set(xs.filter(Boolean))]

type Loaded = Awaited<ReturnType<typeof loadInvoice>>

/** The message covering some of one client's unpaid invoices, all going to the same people. */
function planFor(owed: Loaded[], to: string[], cc: string[], settings: InvoiceSettings, template: { subject: string, body: string }, today: string) {
  const first = owed[0]!
  const sum = (f: (d: Loaded) => number) => owed.reduce((n, d) => n + f(d), 0)
  const totalCents = sum(d => d.invoice.totalCents - d.invoice.paidCents)
  const base = mergeValues(first, settings, today)
  const overdue = Math.max(...owed.map(d => Number(mergeValues(d, settings, today).days_overdue)))
  const values = {
    ...base,
    invoice_number: owed.map(d => d.invoice.number ?? '').join(', '),
    invoice_date: day(owed.map(d => d.invoice.issuedOn).filter(Boolean).sort()[0]),
    due_date: day(owed.map(d => d.invoice.dueOn).filter(Boolean).sort()[0]),
    total: formatCents(sum(d => d.invoice.totalCents)),
    amount_paid: formatCents(sum(d => d.invoice.paidCents)),
    balance_due: formatCents(totalCents),
    days_overdue: String(overdue),
    invoice_list: owed.map(invoiceListLine).join('\n'),
    invoice_count: String(owed.length),
    total_due: formatCents(totalCents),
    matter_title: unique(owed.map(d => d.matterTitle)).join(', '),
    matter_number: unique(owed.map(d => mergeValues(d, settings, today).matter_number)).join(', ')
  }
  return {
    clientName: first.clientName,
    to: to.join(', '),
    cc: cc.join(', '),
    subject: fillTemplate(template.subject, values).replace(/\s*\n\s*/g, ' '),
    body: fillTemplate(template.body, values),
    invoices: owed.map(d => ({ id: d.invoice.id, number: d.invoice.number, matterTitle: d.matterTitle, balanceCents: d.invoice.totalCents - d.invoice.paidCents })),
    totalCents,
    problem: to.length ? null : 'No email address for this client.'
  }
}

/**
 * Works out one reminder per client covering all of that client's chosen
 * invoices, without sending anything. A matter with its own recipients gets a
 * message of its own. Invoices that are not owed (paid, void, still a draft)
 * are left out; a client with none left is skipped.
 */
export async function buildCombinedReminders(db: Db, ids: string[], template: { subject: string, body: string }, settings: InvoiceSettings, today: string): Promise<CombinedPlan[]> {
  const groups = new Map<string, Awaited<ReturnType<typeof loadInvoice>>[]>()
  for (const id of [...new Set(ids)]) {
    const d = await loadInvoice(db, id)
    const list = groups.get(d.invoice.clientId) ?? []
    list.push(d)
    groups.set(d.invoice.clientId, list)
  }

  const plans: CombinedPlan[] = []
  for (const [clientId, all] of groups) {
    const owed = all
      .filter(d => d.invoice.status === 'issued' && d.invoice.totalCents > d.invoice.paidCents)
      .sort((a, b) => (a.invoice.dueOn ?? '').localeCompare(b.invoice.dueOn ?? '') || (a.invoice.number ?? '').localeCompare(b.invoice.number ?? '', undefined, { numeric: true }))
    const first = owed[0] ?? all[0]!
    if (!owed.length) {
      plans.push({ key: clientId, clientId, clientName: first.clientName, to: '', cc: '', subject: '', body: '', invoices: [], totalCents: 0, problem: 'Nothing is owed on the chosen invoices.' })
      continue
    }
    // A matter with its own recipients gets its own message, so people only
    // see the invoices that are theirs; the rest of the client's go together.
    const buckets = new Map<string, { to: string[], cc: string[], list: typeof owed }>()
    for (const d of owed) {
      const r = await recipientsFor(db, d)
      const key = `${r.to.join(',')}|${r.cc.join(',')}`
      const b = buckets.get(key) ?? { to: r.to, cc: r.cc, list: [] }
      b.list.push(d)
      buckets.set(key, b)
    }
    let n = 0
    for (const b of buckets.values()) {
      plans.push({ ...planFor(b.list, b.to, b.cc, settings, template, today), key: `${clientId}:${n++}`, clientId })
    }
  }
  return plans.sort((a, b) => a.clientName.localeCompare(b.clientName, undefined, { sensitivity: 'base' }) || a.key.localeCompare(b.key))
}

/** The same, from the saved settings and the chosen template. */
export async function planCombinedReminders(ids: string[], templateId: string, today: string) {
  const db = useDb()
  const template = (await listTemplates(db, 'statement')).find(t => t.id === templateId) ?? null
  if (!template) throw createError({ statusCode: 400, statusMessage: 'Choose a combined reminder template.' })
  // Each invoice in a combined reminder gets its own link to pay online, listed beside it.
  for (const id of new Set(ids)) await linkForEmail(db, id, null)
  return { template, plans: await buildCombinedReminders(db, ids, template, await loadInvoiceSettings(db), today) }
}

export const validAddresses = (to: string) => parseAddresses(to) ?? []
