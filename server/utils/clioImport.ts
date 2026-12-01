import { eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { contacts, expenses, invoiceLines, invoices, matterContacts, matterStatuses, matters, timeEntries } from '../db/schema'
import { recalcInvoice } from './billing'
import { contactDisplayName } from '#shared/practice'

/**
 * Copying contacts and matters out of Clio happens in three steps that can be
 * tested apart: read everything from Clio, work out a plan against what is
 * already here (nothing is written), then carry the plan out in one transaction.
 * The preview screen stops after the plan.
 */

// ── What Clio sends ────────────────────────────────────────────────────────

interface ClioRef { id: number, name?: string | null }
interface ClioAddress { name?: string | null, street?: string | null, city?: string | null, province?: string | null, postal_code?: string | null, country?: string | null, primary?: boolean | null }

export interface ClioContact {
  id: number
  type?: string | null
  name?: string | null
  first_name?: string | null
  last_name?: string | null
  title?: string | null
  primary_email_address?: string | null
  primary_phone_number?: string | null
  updated_at?: string | null
  company?: ClioRef | null
  addresses?: ClioAddress[] | null
}

export interface ClioMatter {
  id: number
  display_number?: string | null
  description?: string | null
  status?: string | null
  billing_method?: string | null
  open_date?: string | null
  close_date?: string | null
  created_at?: string | null
  updated_at?: string | null
  client?: ClioRef | null
  practice_area?: ClioRef | null
}

export interface ClioRelationship {
  id: number
  description?: string | null
  matter?: { id: number } | null
  contact?: ClioRef | null
}

/** A time entry or an expense; Clio keeps both in one list. */
export interface ClioActivity {
  id: number
  /** TimeEntry, or one of the cost kinds: ExpenseEntry, HardCostEntry, SoftCostEntry. */
  type?: string | null
  date?: string | null
  /** Seconds, for time entries. */
  quantity?: number | null
  quantity_in_hours?: number | null
  rounded_quantity_in_hours?: number | null
  /** Hourly rate for time; unit price for an expense. Dollars. */
  price?: number | string | null
  total?: number | string | null
  note?: string | null
  billed?: boolean | null
  non_billable?: boolean | null
  flat_rate?: boolean | null
  updated_at?: string | null
  matter?: { id: number } | null
  user?: ClioRef | null
  expense_category?: ClioRef | null
  vendor?: ClioRef | null
}

export interface ClioData {
  contacts: ClioContact[]
  matters: ClioMatter[]
  relationships: ClioRelationship[]
  /** Left out by callers that only want contacts and matters. */
  activities?: ClioActivity[]
  /** Things the reader had to work around, shown on the preview. */
  notes: string[]
}

// ── Reading from Clio ──────────────────────────────────────────────────────

interface Page<T> { data: T[], meta?: { paging?: { next?: string } } }
type Fetcher = <T>(path: string, query?: Record<string, string | number>) => Promise<T>

/**
 * Reads every record of one kind. Clio rejects a whole request when it does
 * not know one of the fields asked for, so `fieldSets` runs from the fullest
 * list to the safest and the first one Clio accepts is used.
 */
async function readAll<T>(get: Fetcher, path: string, fieldSets: string[]): Promise<{ rows: T[], fieldSet: number }> {
  for (let i = 0; i < fieldSets.length; i++) {
    try {
      const rows: T[] = []
      let page = await get<Page<T>>(path, { fields: fieldSets[i]!, limit: 200, order: 'id(asc)' })
      for (let n = 0; ; n++) {
        rows.push(...page.data)
        const next = page.meta?.paging?.next
        if (!next || !page.data.length) break
        if (n >= 1000) throw createError({ statusCode: 502, statusMessage: 'Clio kept sending more pages than expected' })
        page = await get<Page<T>>(next)
      }
      return { rows, fieldSet: i }
    }
    catch (e: any) {
      const rejectedFields = e?.data?.clioStatus === 400 || e?.data?.data?.clioStatus === 400
      if (!rejectedFields || i === fieldSets.length - 1) throw e
    }
  }
  throw new Error('unreachable')
}

const CONTACT_BASE = 'id,type,name,first_name,last_name,title,primary_email_address,primary_phone_number,updated_at'
const MATTER_BASE = 'id,display_number,description,status,open_date,close_date,created_at,updated_at,client{id,name}'

const ACTIVITY_BASE = 'id,type,date,quantity,price,total,note,updated_at,matter{id}'

export async function readClio(get: Fetcher = clioFetch): Promise<ClioData> {
  const notes: string[] = []

  const c = await readAll<ClioContact>(get, '/contacts.json', [
    `${CONTACT_BASE},company{id,name},addresses{name,street,city,province,postal_code,country,primary}`,
    `${CONTACT_BASE},company{id,name}`,
    CONTACT_BASE
  ])
  if (c.fieldSet >= 1) notes.push('Clio would not send mailing addresses, so contacts come across without them.')
  if (c.fieldSet >= 2) notes.push('Clio would not say which company each person belongs to, so people are not linked to companies.')

  const m = await readAll<ClioMatter>(get, '/matters.json', [
    `${MATTER_BASE},practice_area{id,name},billing_method`,
    `${MATTER_BASE},practice_area{id,name}`,
    MATTER_BASE
  ])
  if (m.fieldSet >= 1) notes.push('Clio would not say how each matter is billed, so every matter comes across as hourly.')
  if (m.fieldSet >= 2) notes.push('Clio would not send practice areas, so matters come across without one.')

  let relationships: ClioRelationship[] = []
  try {
    relationships = (await readAll<ClioRelationship>(get, '/relationships.json', ['id,description,matter{id},contact{id,name}'])).rows
  }
  catch (e: any) {
    // Related parties are a nice-to-have; contacts and matters still import without them.
    if (e?.statusCode === 409) throw e
    notes.push('Clio would not send the related contacts on each matter, so only each matter\'s client is linked.')
  }

  let activities: ClioActivity[] = []
  try {
    const a = await readAll<ClioActivity>(get, '/activities.json', [
      `${ACTIVITY_BASE},quantity_in_hours,rounded_quantity_in_hours,billed,non_billable,flat_rate,user{id,name},expense_category{id,name},vendor{id,name}`,
      `${ACTIVITY_BASE},quantity_in_hours,billed,non_billable,user{id,name}`,
      ACTIVITY_BASE
    ])
    activities = a.rows
    if (a.fieldSet >= 1) notes.push('Clio would not send expense categories or vendors, so expenses come across without them.')
    if (a.fieldSet >= 2) notes.push('Clio would not say which time and expenses were already billed or non-billable, so all of it comes across as billable and unbilled. Check before invoicing.')
  }
  catch (e: any) {
    if (e?.statusCode === 409) throw e
    const why = e?.data?.clioMessage ? ` (${e.data.clioMessage})` : ''
    notes.push(`Clio would not send time and expenses${why}, so only contacts and matters are copied.`)
  }

  return { contacts: c.rows, matters: m.rows, relationships, activities, notes }
}

// ── Working out the plan ───────────────────────────────────────────────────

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

interface ContactValues {
  type: 'person' | 'company'
  firstName: string | null
  lastName: string | null
  companyName: string | null
  displayName: string
  jobTitle: string | null
  email: string | null
  phone: string | null
  address: string | null
}

interface ContactStep {
  clioId: number
  /** create: new here. link: same name already here, so it is tied to Clio rather than duplicated. */
  action: 'create' | 'link' | 'update' | 'unchanged'
  existingId?: string
  values: ContactValues
  companyClioId: number | null
  clioUpdatedAt: Date | null
}

interface MatterStep {
  clioId: number
  action: 'create' | 'update' | 'unchanged'
  existingId?: string
  clientClioId: number
  number: string
  title: string
  statusId: string
  practiceArea: string | null
  billingMode: 'hourly' | 'flat_fee'
  openedOn: string
  closedOn: string | null
  clioUpdatedAt: Date | null
}

interface TimeStep {
  clioId: number
  action: 'create' | 'update' | 'unchanged'
  existingId?: string
  matterClioId: number
  workedOn: string
  minutes: number
  description: string
  billable: boolean
  rateCents: number | null
  billedInClio: boolean
  clioUpdatedAt: Date | null
}

interface ExpenseStep {
  clioId: number
  action: 'create' | 'update' | 'unchanged'
  existingId?: string
  matterClioId: number
  incurredOn: string
  amountCents: number
  description: string
  category: string | null
  kind: 'hard' | 'soft'
  billable: boolean
  vendorClioId: number | null
  billedInClio: boolean
  clioUpdatedAt: Date | null
  /** A time entry an earlier import made from this expense by mistake; it is removed. */
  replacesTimeId?: string
}

interface EntryCounts { inClio: number, create: number, update: number, unchanged: number, skip: number }

export interface ImportSummary {
  time: EntryCounts & { addHours: number, addUnbilledHours: number, addUnbilledCents: number }
  expenses: EntryCounts & { addCents: number, addUnbilledCents: number, /** Expenses an earlier import filed as time, now moved. */ fromTime?: number }
  /** How many different Clio users the time belongs to; all of it is filed under the person importing. */
  timekeepers: number
  contacts: { inClio: number, create: number, link: number, update: number, unchanged: number, skip: number }
  matters: { inClio: number, create: number, update: number, unchanged: number, skip: number }
  parties: { add: number }
  notes: string[]
  /** Records left out, with the reason. Capped so the screen stays readable. */
  problems: { kind: 'contact' | 'matter' | 'time' | 'expense', label: string, reason: string }[]
  problemCount: number
  samples: {
    contacts: { name: string, type: string, email: string | null, company: string | null }[]
    matters: { number: string, title: string, client: string, status: string }[]
  }
}

export interface ImportPlan {
  contacts: ContactStep[]
  matters: MatterStep[]
  parties: { matterClioId: number, contactClioId: number, role: string }[]
  time: TimeStep[]
  expenses: ExpenseStep[]
  summary: ImportSummary
}

/**
 * Text from Clio, tidied: trimmed, and without stray control characters.
 * Postgres refuses a NUL in text, and Clio does hand some over mid-sentence.
 */
const clean = (v: unknown) => {
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim() : ''
  return s || null
}
const cut = (s: string, n: number) => s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s
const asDate = (v: unknown) => {
  const d = typeof v === 'string' ? new Date(v) : null
  return d && !Number.isNaN(d.getTime()) ? d : null
}
const asDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null
const nameKey = (type: string, name: string) => `${type}:${name.trim().toLowerCase().replace(/\s+/g, ' ')}`

function formatAddress(list: ClioAddress[] | null | undefined) {
  const a = list?.find(x => x.primary) ?? list?.[0]
  if (!a) return null
  const cityLine = [[clean(a.city), clean(a.province)].filter(Boolean).join(', '), clean(a.postal_code)].filter(Boolean).join(' ')
  return [clean(a.street), cityLine, clean(a.country)].filter(Boolean).join('\n') || null
}

export function contactValues(c: ClioContact): ContactValues | null {
  const type = String(c.type ?? '').toLowerCase() === 'company' ? 'company' as const : 'person' as const
  const name = clean(c.name)
  let firstName = type === 'person' ? clean(c.first_name) : null
  let lastName = type === 'person' ? clean(c.last_name) : null
  // Some Clio people only have the combined name filled in.
  if (type === 'person' && !firstName && !lastName && name) {
    const parts = name.split(/\s+/)
    lastName = parts.pop()!
    firstName = parts.join(' ') || null
  }
  const companyName = type === 'company' ? name : null
  if (type === 'company' ? !companyName : !firstName && !lastName) return null
  return {
    type, firstName, lastName, companyName,
    displayName: contactDisplayName({ type, firstName, lastName, companyName }),
    jobTitle: type === 'person' ? clean(c.title) : null,
    email: clean(c.primary_email_address),
    phone: clean(c.primary_phone_number),
    address: formatAddress(c.addresses)
  }
}

const ORDER = ['contact', 'matter', 'time', 'expense']

const isNewer = (clio: Date | null, stored: Date | null) => !!clio && (!stored || clio.getTime() > stored.getTime())

export async function planImport(db: Db | Tx, data: ClioData): Promise<ImportPlan> {
  const problems: ImportSummary['problems'] = []
  const today = new Date().toISOString().slice(0, 10)

  // Contacts
  const existing = await db.select({ id: contacts.id, type: contacts.type, displayName: contacts.displayName, clioId: contacts.clioId, clioUpdatedAt: contacts.clioUpdatedAt }).from(contacts)
  const byClioId = new Map(existing.filter(e => e.clioId != null).map(e => [e.clioId!, e]))
  const unlinked = new Map<string, string[]>()
  for (const e of existing) {
    if (e.clioId != null) continue
    const key = nameKey(e.type, e.displayName)
    unlinked.set(key, [...(unlinked.get(key) ?? []), e.id])
  }

  const contactSteps: ContactStep[] = []
  const known = new Map<number, ContactStep>()
  for (const c of data.contacts) {
    const values = contactValues(c)
    if (!values) {
      problems.push({ kind: 'contact', label: `Clio contact ${c.id}`, reason: 'It has no name.' })
      continue
    }
    const clioUpdatedAt = asDate(c.updated_at)
    const step: ContactStep = { clioId: c.id, action: 'create', values, companyClioId: values.type === 'person' ? c.company?.id ?? null : null, clioUpdatedAt }
    const linked = byClioId.get(c.id)
    if (linked) {
      step.existingId = linked.id
      step.action = isNewer(clioUpdatedAt, linked.clioUpdatedAt) ? 'update' : 'unchanged'
    }
    else {
      const same = unlinked.get(nameKey(values.type, values.displayName))
      if (same?.length === 1) {
        step.action = 'link'
        step.existingId = same[0]
        same.length = 0
      }
    }
    contactSteps.push(step)
    known.set(c.id, step)
  }

  // Matters
  const statuses = await db.select().from(matterStatuses).orderBy(matterStatuses.sort)
  const statusFor = (clio: string | null | undefined) => {
    const s = String(clio ?? '').toLowerCase()
    const closed = s === 'closed'
    return statuses.find(x => x.name.toLowerCase() === s)
      ?? statuses.find(x => x.isClosed === closed)
      ?? statuses[0]
  }
  if (!statuses.length && data.matters.length) throw createError({ statusCode: 500, statusMessage: 'No matter statuses are set up' })

  const existingMatters = await db.select({ id: matters.id, number: matters.number, clioId: matters.clioId, clioUpdatedAt: matters.clioUpdatedAt }).from(matters)
  const matterByClioId = new Map(existingMatters.filter(e => e.clioId != null).map(e => [e.clioId!, e]))
  const takenNumbers = new Set(existingMatters.filter(e => e.clioId == null).map(e => e.number))

  const matterSteps: MatterStep[] = []
  const knownMatters = new Map<number, MatterStep>()
  for (const m of data.matters) {
    const number = clean(m.display_number) ?? `CLIO-${m.id}`
    const label = [number, clean(m.description)].filter(Boolean).join(' · ')
    const skip = (reason: string) => problems.push({ kind: 'matter', label: cut(label, 90), reason })
    if (!m.client?.id) { skip('It has no client in Clio.'); continue }
    if (!known.has(m.client.id)) { skip(`Its client${clean(m.client.name) ? ` (${clean(m.client.name)})` : ''} is not among the contacts Clio sent.`); continue }
    const linked = matterByClioId.get(m.id)
    if (!linked && takenNumbers.has(number)) { skip('A matter with this number already exists here.'); continue }
    takenNumbers.add(number)

    const status = statusFor(m.status)!
    const clioUpdatedAt = asDate(m.updated_at)
    const description = clean(m.description)
    const step: MatterStep = {
      clioId: m.id,
      action: !linked ? 'create' : isNewer(clioUpdatedAt, linked.clioUpdatedAt) ? 'update' : 'unchanged',
      existingId: linked?.id,
      clientClioId: m.client.id,
      number: cut(number, 60),
      title: description ? cut(description.split('\n')[0]!, 200) : number,
      statusId: status.id,
      practiceArea: clean(m.practice_area?.name),
      billingMode: String(m.billing_method ?? '').toLowerCase().startsWith('flat') ? 'flat_fee' : 'hourly',
      openedOn: asDay(m.open_date) ?? asDay(m.created_at) ?? today,
      closedOn: status.isClosed ? asDay(m.close_date) : null,
      clioUpdatedAt
    }
    matterSteps.push(step)
    knownMatters.set(m.id, step)
  }

  // Related contacts on matters
  const have = new Set<string>()
  const linkedRows = await db.select({ m: matters.clioId, c: contacts.clioId, role: matterContacts.role })
    .from(matterContacts)
    .innerJoin(matters, eq(matters.id, matterContacts.matterId))
    .innerJoin(contacts, eq(contacts.id, matterContacts.contactId))
    .where(isNotNull(matters.clioId))
  for (const r of linkedRows) have.add(`${r.m}:${r.c}:${r.role}`)
  const parties: ImportPlan['parties'] = []
  for (const r of data.relationships) {
    if (!r.matter?.id || !r.contact?.id || !knownMatters.has(r.matter.id) || !known.has(r.contact.id)) continue
    const role = cut(clean(r.description) ?? 'Related party', 80)
    const key = `${r.matter.id}:${r.contact.id}:${role}`
    if (have.has(key)) continue
    have.add(key)
    parties.push({ matterClioId: r.matter.id, contactClioId: r.contact.id, role })
  }

  // Time and expenses
  const cents = (v: unknown) => {
    const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
    return Number.isFinite(n) ? Math.round(n * 100) : null
  }
  const existingTime = new Map((await db.select({ id: timeEntries.id, clioId: timeEntries.clioId, clioUpdatedAt: timeEntries.clioUpdatedAt, invoiceStatus: invoices.status })
    .from(timeEntries).leftJoin(invoices, eq(invoices.id, timeEntries.invoiceId)).where(isNotNull(timeEntries.clioId))).map(e => [e.clioId!, e]))
  const existingExpenses = new Map((await db.select({ id: expenses.id, clioId: expenses.clioId, clioUpdatedAt: expenses.clioUpdatedAt }).from(expenses).where(isNotNull(expenses.clioId))).map(e => [e.clioId!, e]))
  const timeSteps: TimeStep[] = []
  const expenseSteps: ExpenseStep[] = []
  const timekeepers = new Set<number>()
  let timeInClio = 0
  let expensesInClio = 0
  for (const a of data.activities ?? []) {
    // Clio has one kind of time entry and several kinds of cost (ExpenseEntry, HardCostEntry,
    // SoftCostEntry), so anything that is not time is an expense.
    const type = String(a.type ?? '').toLowerCase()
    const isExpense = type !== '' && !type.startsWith('time')
    const kind = isExpense ? 'expense' as const : 'time' as const
    if (isExpense) expensesInClio++
    else timeInClio++
    const day = asDay(a.date)
    const matter = a.matter?.id ? knownMatters.get(a.matter.id) : undefined
    const label = cut([day ?? 'No date', matter?.number, clean(a.note)].filter(Boolean).join(' · '), 90)
    const skip = (reason: string) => problems.push({ kind, label, reason })
    if (!a.matter?.id) { skip('It is not on a matter in Clio.'); continue }
    if (!matter) { skip('Its matter is not being copied.'); continue }
    if (!day) { skip('It has no date.'); continue }
    const clioUpdatedAt = asDate(a.updated_at)
    const billable = a.non_billable !== true
    const billedInClio = a.billed === true
    const description = cut(clean(a.note) ?? '', 4000)

    if (isExpense) {
      const amountCents = cents(a.total) ?? cents(a.price)
      if (!amountCents || amountCents <= 0) { skip('It has no amount.'); continue }
      const linked = existingExpenses.get(a.id)
      const misfiled = existingTime.get(a.id)
      if (misfiled && (misfiled.invoiceStatus === 'issued' || misfiled.invoiceStatus === 'paid')) {
        skip('An earlier import filed it as time and it is on an issued invoice. Void that invoice, then import again.')
        continue
      }
      expenseSteps.push({
        clioId: a.id,
        action: !linked ? 'create' : isNewer(clioUpdatedAt, linked.clioUpdatedAt) ? 'update' : 'unchanged',
        existingId: linked?.id,
        matterClioId: a.matter.id,
        incurredOn: day,
        amountCents,
        description,
        category: clean(a.expense_category?.name),
        kind: type.startsWith('soft') ? 'soft' : 'hard',
        billable,
        vendorClioId: a.vendor?.id && known.has(a.vendor.id) ? a.vendor.id : null,
        billedInClio,
        clioUpdatedAt,
        replacesTimeId: misfiled?.id
      })
      continue
    }

    const hours = a.rounded_quantity_in_hours ?? a.quantity_in_hours ?? (typeof a.quantity === 'number' ? a.quantity / 3600 : null)
    const minutes = hours == null ? 0 : Math.round(hours * 60)
    if (minutes <= 0) { skip(a.flat_rate ? 'It is a flat fee with no time recorded. Flat fees come across with bills.' : 'It has no time recorded.'); continue }
    if (minutes > 1440) { skip('It records more than 24 hours in one day.'); continue }
    if (a.user?.id) timekeepers.add(a.user.id)
    const linked = existingTime.get(a.id)
    timeSteps.push({
      clioId: a.id,
      action: !linked ? 'create' : isNewer(clioUpdatedAt, linked.clioUpdatedAt) ? 'update' : 'unchanged',
      existingId: linked?.id,
      matterClioId: a.matter.id,
      workedOn: day,
      minutes,
      description,
      billable,
      rateCents: a.flat_rate ? null : cents(a.price),
      billedInClio,
      clioUpdatedAt
    })
  }
  const newTime = timeSteps.filter(s => s.action === 'create')
  const newExpenses = expenseSteps.filter(s => s.action === 'create')
  const unbilled = <T extends { billable: boolean, billedInClio: boolean }>(s: T) => s.billable && !s.billedInClio
  const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0)
  const hours = (minutes: number) => Math.round(minutes / 6) / 10

  const count = <T extends { action: string }>(steps: T[], action: string) => steps.filter(s => s.action === action).length
  const statusName = new Map(statuses.map(s => [s.id, s.name]))
  const summary: ImportSummary = {
    time: {
      inClio: timeInClio,
      create: newTime.length,
      update: count(timeSteps, 'update'),
      unchanged: count(timeSteps, 'unchanged'),
      skip: problems.filter(p => p.kind === 'time').length,
      addHours: hours(sum(newTime, s => s.minutes)),
      addUnbilledHours: hours(sum(newTime.filter(unbilled), s => s.minutes)),
      addUnbilledCents: sum(newTime.filter(unbilled), s => Math.round(s.minutes * (s.rateCents ?? 0) / 60))
    },
    expenses: {
      inClio: expensesInClio,
      create: newExpenses.length,
      update: count(expenseSteps, 'update'),
      unchanged: count(expenseSteps, 'unchanged'),
      skip: problems.filter(p => p.kind === 'expense').length,
      addCents: sum(newExpenses, s => s.amountCents),
      addUnbilledCents: sum(newExpenses.filter(unbilled), s => s.amountCents),
      fromTime: expenseSteps.filter(s => s.replacesTimeId).length
    },
    timekeepers: timekeepers.size,
    contacts: {
      inClio: data.contacts.length,
      create: count(contactSteps, 'create'),
      link: count(contactSteps, 'link'),
      update: count(contactSteps, 'update'),
      unchanged: count(contactSteps, 'unchanged'),
      skip: problems.filter(p => p.kind === 'contact').length
    },
    matters: {
      inClio: data.matters.length,
      create: count(matterSteps, 'create'),
      update: count(matterSteps, 'update'),
      unchanged: count(matterSteps, 'unchanged'),
      skip: problems.filter(p => p.kind === 'matter').length
    },
    parties: { add: parties.length },
    notes: data.notes,
    // Contacts and matters first: one of those left out explains many entries left out.
    problems: [...problems].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)).slice(0, 100),
    problemCount: problems.length,
    samples: {
      contacts: contactSteps.filter(s => s.action === 'create').slice(0, 8).map(s => ({
        name: s.values.displayName,
        type: s.values.type,
        email: s.values.email,
        company: s.companyClioId ? known.get(s.companyClioId)?.values.displayName ?? null : null
      })),
      matters: matterSteps.filter(s => s.action === 'create').slice(0, 8).map(s => ({
        number: s.number,
        title: s.title,
        client: known.get(s.clientClioId)!.values.displayName,
        status: statusName.get(s.statusId) ?? ''
      }))
    }
  }
  return { contacts: contactSteps, matters: matterSteps, parties, time: timeSteps, expenses: expenseSteps, summary }
}

// ── Carrying the plan out ──────────────────────────────────────────────────

function chunks<T>(list: T[], size = 500) {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/**
 * Writes the plan. Call inside a transaction so a failure leaves nothing
 * half-copied. Time and expenses are filed under `userId`, the person importing.
 */
export async function applyImport(tx: Tx, plan: ImportPlan, userId?: string) {
  const now = new Date()
  const contactId = new Map<number, string>()

  for (const s of plan.contacts) if (s.existingId) contactId.set(s.clioId, s.existingId)

  for (const batch of chunks(plan.contacts.filter(s => s.action === 'create'))) {
    const rows = await tx.insert(contacts)
      .values(batch.map(s => ({ ...s.values, clioId: s.clioId, clioUpdatedAt: s.clioUpdatedAt })))
      .returning({ id: contacts.id, clioId: contacts.clioId })
    for (const r of rows) contactId.set(r.clioId!, r.id)
  }

  for (const s of plan.contacts) {
    if (s.action === 'link') {
      // The record was already here: tie it to Clio and only fill in what is blank.
      await tx.update(contacts).set({
        clioId: s.clioId,
        clioUpdatedAt: s.clioUpdatedAt,
        jobTitle: sql`coalesce(nullif(${contacts.jobTitle}, ''), ${s.values.jobTitle})`,
        email: sql`coalesce(nullif(${contacts.email}, ''), ${s.values.email})`,
        phone: sql`coalesce(nullif(${contacts.phone}, ''), ${s.values.phone})`,
        address: sql`coalesce(nullif(${contacts.address}, ''), ${s.values.address})`,
        updatedAt: now
      }).where(eq(contacts.id, s.existingId!))
    }
    else if (s.action === 'update') {
      const { address, ...rest } = s.values
      // An address Clio did not send must not blank one already here.
      await tx.update(contacts).set({ ...rest, ...(address ? { address } : {}), clioUpdatedAt: s.clioUpdatedAt, updatedAt: now })
        .where(eq(contacts.id, s.existingId!))
    }
  }

  // Companies can only be pointed at once every contact has an id here.
  for (const s of plan.contacts) {
    if (!s.companyClioId || s.action === 'unchanged') continue
    const companyId = contactId.get(s.companyClioId)
    const id = contactId.get(s.clioId)
    if (!companyId || !id || companyId === id) continue
    await tx.update(contacts)
      .set(s.action === 'link' ? { companyId: sql`coalesce(${contacts.companyId}, ${companyId}::uuid)` } : { companyId })
      .where(eq(contacts.id, id))
  }

  const matterId = new Map<number, string>()
  for (const s of plan.matters) if (s.existingId) matterId.set(s.clioId, s.existingId)

  const row = (s: ImportPlan['matters'][number]) => ({
    number: s.number,
    title: s.title,
    clientId: contactId.get(s.clientClioId)!,
    statusId: s.statusId,
    practiceArea: s.practiceArea,
    openedOn: s.openedOn,
    closedOn: s.closedOn,
    clioUpdatedAt: s.clioUpdatedAt
  })
  for (const batch of chunks(plan.matters.filter(s => s.action === 'create'))) {
    const rows = await tx.insert(matters)
      .values(batch.map(s => ({ ...row(s), billingMode: s.billingMode, clioId: s.clioId })))
      .returning({ id: matters.id, clioId: matters.clioId })
    for (const r of rows) matterId.set(r.clioId!, r.id)
  }
  for (const s of plan.matters.filter(s => s.action === 'update')) {
    // Billing terms are left alone: rates are set here, not copied from Clio.
    await tx.update(matters).set({ ...row(s), updatedAt: now }).where(eq(matters.id, s.existingId!))
  }

  for (const batch of chunks(plan.parties)) {
    const values = batch
      .map(p => ({ matterId: matterId.get(p.matterClioId), contactId: contactId.get(p.contactClioId), role: p.role }))
      .filter((v): v is { matterId: string, contactId: string, role: string } => !!v.matterId && !!v.contactId)
    if (values.length) await tx.insert(matterContacts).values(values).onConflictDoNothing()
  }

  if (!plan.time.length && !plan.expenses.length) return
  if (!userId) throw new Error('Time and expenses need a user to be filed under')

  const timeRow = (s: ImportPlan['time'][number]) => ({
    matterId: matterId.get(s.matterClioId)!,
    workedOn: s.workedOn,
    minutes: s.minutes,
    description: s.description,
    billable: s.billable,
    rateCents: s.rateCents,
    billedInClio: s.billedInClio,
    clioUpdatedAt: s.clioUpdatedAt
  })
  for (const batch of chunks(plan.time.filter(s => s.action === 'create'))) {
    await tx.insert(timeEntries).values(batch.map(s => ({ ...timeRow(s), userId, clioId: s.clioId })))
  }
  for (const s of plan.time.filter(s => s.action === 'update')) {
    await tx.update(timeEntries).set({ ...timeRow(s), updatedAt: now }).where(eq(timeEntries.id, s.existingId!))
  }

  // Expenses that an earlier import filed as time: take the time entries away, off any draft invoice too.
  const misfiled = plan.expenses.map(s => s.replacesTimeId).filter((id): id is string => !!id)
  for (const ids of chunks(misfiled)) {
    const lines = await tx.delete(invoiceLines).where(inArray(invoiceLines.timeEntryId, ids)).returning({ invoiceId: invoiceLines.invoiceId })
    await tx.delete(timeEntries).where(inArray(timeEntries.id, ids))
    for (const invoiceId of new Set(lines.map(l => l.invoiceId))) await recalcInvoice(tx, invoiceId)
  }

  const expenseRow = (s: ImportPlan['expenses'][number]) => ({
    matterId: matterId.get(s.matterClioId)!,
    incurredOn: s.incurredOn,
    amountCents: s.amountCents,
    description: s.description,
    category: s.category,
    kind: s.kind,
    billable: s.billable,
    vendorId: s.vendorClioId ? contactId.get(s.vendorClioId) ?? null : null,
    billedInClio: s.billedInClio,
    clioUpdatedAt: s.clioUpdatedAt
  })
  for (const batch of chunks(plan.expenses.filter(s => s.action === 'create'))) {
    await tx.insert(expenses).values(batch.map(s => ({ ...expenseRow(s), userId, clioId: s.clioId })))
  }
  for (const s of plan.expenses.filter(s => s.action === 'update')) {
    await tx.update(expenses).set({ ...expenseRow(s), updatedAt: now }).where(eq(expenses.id, s.existingId!))
  }
}
