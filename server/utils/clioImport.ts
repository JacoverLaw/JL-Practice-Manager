import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { bankRules, captureRules, contacts, expenses, invoiceCredits, invoiceLines, invoices, matterContacts, matterStatuses, matters, payments, timeEntries } from '../db/schema'
import { takeCarried, type CarriedContact, type CarriedMatter } from './reset'
import { recalcInvoice } from './billing'
import { syncBillFromClio } from './bills'
import { reserveMatterNumbers } from './practice'
import { standardRateCents } from './rates'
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
  /** The rate agreed for this matter, when it differs from each person's usual rate. Dollars. */
  custom_rate?: { type?: string | null, rates?: { rate?: number | string | null, user?: { id: number } | null }[] | null } | null
}

/** A person at the firm in Clio, with their usual hourly rate in dollars. */
export interface ClioUser { id: number, name?: string | null, rate?: number | string | null, enabled?: boolean | null }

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
  /** The bill this entry is on, when it has been billed. */
  bill?: { id: number } | null
}

/** An invoice. Money is in dollars. */
export interface ClioBill {
  id: number
  number?: string | null
  /** draft, awaiting_approval, awaiting_payment, paid, void, deleted. */
  state?: string | null
  issued_at?: string | null
  due_at?: string | null
  paid_at?: string | null
  total?: number | string | null
  paid?: number | string | null
  /** What is still owed. */
  balance?: number | string | null
  updated_at?: string | null
  client?: ClioRef | null
  matters?: { id: number }[] | null
}

/**
 * Money or a credit put against one bill. A payment split over three bills is
 * three allocations; a credit note (which is also how Clio records a write-off)
 * is an allocation whose parent is a CreditMemo.
 */
export interface ClioAllocation {
  id: number
  amount?: number | string | null
  date?: string | null
  description?: string | null
  voided_at?: string | null
  bill?: { id: number } | null
  /** Payment or CreditMemo. */
  parent?: { id?: number, type?: string | null } | null
  /** The bank account the money came from: operating or trust. */
  source?: { id?: number, name?: string | null, type?: string | null } | null
}

export interface ClioData {
  contacts: ClioContact[]
  matters: ClioMatter[]
  relationships: ClioRelationship[]
  /** Left out by callers that only want contacts and matters. */
  activities?: ClioActivity[]
  /** Left out by callers that do not want invoices. */
  bills?: ClioBill[]
  /** Left out when Clio would not send them; each invoice then shows one amount paid or credited. */
  allocations?: ClioAllocation[]
  /** Ids of time and expenses written off in Clio before they were billed. */
  writtenOffIds?: number[]
  /** Left out when Clio would not send them; rates then come from each matter's own time entries. */
  users?: ClioUser[]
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
async function readAll<T>(get: Fetcher, path: string, fieldSets: string[], order: string | null = 'id(asc)', extra: Record<string, string> = {}): Promise<{ rows: T[], fieldSet: number }> {
  for (let i = 0; i < fieldSets.length; i++) {
    try {
      const rows: T[] = []
      let page = await get<Page<T>>(path, { fields: fieldSets[i]!, limit: 200, ...(order ? { order } : {}), ...extra })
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

const BILL_BASE = 'id,number,state,issued_at,due_at,total,paid,balance,updated_at'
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
    // Clio allows fields to be picked one level down only; the rates inside custom_rate come with their usual fields.
    `${MATTER_BASE},practice_area{id,name},billing_method,custom_rate{type,rates}`,
    `${MATTER_BASE},practice_area{id,name},billing_method,custom_rate`,
    `${MATTER_BASE},practice_area{id,name},billing_method`,
    `${MATTER_BASE},practice_area{id,name}`,
    MATTER_BASE
  ])
  if (m.fieldSet >= 2) notes.push('Clio would not send the rate agreed for each matter, so hourly rates come from each matter\'s latest time entry, or your usual rate.')
  if (m.fieldSet >= 3) notes.push('Clio would not say how each matter is billed, so every matter comes across as hourly.')
  if (m.fieldSet >= 4) notes.push('Clio would not send practice areas, so matters come across without one.')

  let clioUsers: ClioUser[] | undefined
  try {
    clioUsers = (await readAll<ClioUser>(get, '/users.json', ['id,name,rate,enabled', 'id,name,rate'])).rows
  }
  catch (e: any) {
    if (e?.statusCode === 409) throw e
    notes.push('Clio would not send your usual hourly rate, so a matter with no time entries and no rate of its own comes across without a rate.')
  }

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
    const full = `${ACTIVITY_BASE},quantity_in_hours,rounded_quantity_in_hours,billed,non_billable,flat_rate,user{id,name},expense_category{id,name},vendor{id,name}`
    const reduced = `${ACTIVITY_BASE},quantity_in_hours,billed,non_billable,user{id,name}`
    const sets = [`${full},bill{id}`, full, `${reduced},bill{id}`, reduced, ACTIVITY_BASE]
    const a = await readAll<ClioActivity>(get, '/activities.json', sets)
    activities = a.rows
    const used = sets[a.fieldSet]!
    if (!used.includes('bill{')) notes.push('Clio would not say which invoice each entry was billed on, so copied invoices show their totals without the individual time and expense lines.')
    if (!used.includes('vendor{')) notes.push('Clio would not send expense categories or vendors, so expenses come across without them.')
    if (!used.includes('billed')) notes.push('Clio would not say which time and expenses were already billed or non-billable, so all of it comes across as billable and unbilled. Check before invoicing.')
  }
  catch (e: any) {
    if (e?.statusCode === 409) throw e
    const why = e?.data?.clioMessage ? ` (${e.data.clioMessage})` : ''
    notes.push(`Clio would not send time and expenses${why}, so only contacts and matters are copied.`)
  }

  let bills: ClioBill[] = []
  try {
    const sets = [
      `${BILL_BASE},paid_at,client{id,name},matters{id}`,
      `${BILL_BASE},client{id,name},matters{id}`,
      `${BILL_BASE},client{id,name}`,
      BILL_BASE
    ]
    let b: Awaited<ReturnType<typeof readAll<ClioBill>>>
    try {
      b = await readAll<ClioBill>(get, '/bills.json', sets)
    }
    catch (e: any) {
      if (e?.statusCode === 409) throw e
      // Asked again without a sort order, in case that is what Clio objected to.
      b = await readAll<ClioBill>(get, '/bills.json', sets, null)
    }
    bills = b.rows
    if (b.fieldSet >= 2) notes.push('Clio would not say which matter each invoice belongs to, so that is worked out from the time and expenses on it.')
  }
  catch (e: any) {
    if (e?.statusCode === 409) throw e
    const why = e?.data?.clioMessage ? ` (${e.data.clioMessage})` : ''
    notes.push(`Clio would not send invoices${why}, so none are copied.`)
  }

  let allocations: ClioAllocation[] | undefined
  if (bills.length) {
    try {
      const base = 'id,amount,date,bill{id}'
      const sets = [
        `${base},description,voided_at,parent{id,type},source{id,name,type}`,
        `${base},description,voided_at,parent{id,type}`,
        `${base},voided_at,parent{id,type}`,
        `${base},voided_at`,
        base
      ]
      const a = await readAll<ClioAllocation>(get, '/allocations.json', sets)
      allocations = a.rows
      const used = sets[a.fieldSet]!
      if (!used.includes('parent{')) notes.push('Clio would not say which amounts were payments and which were credit notes or write-offs, so all of them come across as payments.')
      else if (!used.includes('source{')) notes.push('Clio would not say which payments came from trust, so none are marked that way.')
      if (!used.includes('voided_at')) notes.push('Clio would not say which payments were later voided. Check the amounts paid against Clio.')
    }
    catch (e: any) {
      if (e?.statusCode === 409) throw e
      notes.push('Clio would not send individual payments, so each invoice shows one amount paid or credited, dated when Clio last marked it.')
    }
  }

  let writtenOffIds: number[] | undefined
  if (activities.length) {
    try {
      writtenOffIds = (await readAll<{ id: number }>(get, '/activities.json', ['id'], 'id(asc)', { status: 'written_off' })).rows.map(r => r.id)
    }
    catch (e: any) {
      if (e?.statusCode === 409) throw e
      notes.push('Clio would not say which time and expenses were written off, so any written off before billing come across as unbilled. Check before invoicing.')
    }
  }

  return { contacts: c.rows, matters: m.rows, relationships, activities, bills, allocations, writtenOffIds, users: clioUsers, notes }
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
  title: string
  statusId: string
  practiceArea: string | null
  billingMode: 'hourly' | 'flat_fee'
  /** What new time on the matter should be priced at, and where that came from. Only fills a rate that is blank here. */
  hourlyRateCents: number | null
  rateFrom: 'matter' | 'time' | 'usual' | null
  /** The flat fee agreed in Clio, for a flat-fee matter. */
  flatFeeCents: number | null
  /** The matter here has no rate yet, so this one will be put on it. */
  fillsRate: boolean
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
  writtenOff: boolean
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
  writtenOff: boolean
  clioUpdatedAt: Date | null
  /** A time entry an earlier import made from this expense by mistake; it is removed. */
  replacesTimeId?: string
}

interface InvoiceStep {
  clioId: number
  /** kept: already here and a payment was recorded on it here, so it is left alone. */
  action: 'create' | 'update' | 'unchanged' | 'kept'
  existingId?: string
  matterClioId: number
  number: string
  status: 'issued' | 'paid' | 'void'
  issuedOn: string
  dueOn: string | null
  totalCents: number
  /** Paid or credited in Clio: the total less what Clio says is still owed. */
  paidCents: number
  paidOn: string
  /** The money received, one row per payment in Clio. A row without a Clio id is what Clio's payments did not account for. */
  receipts: { clioId: number | null, date: string, cents: number, note: string }[]
  /** Credit notes and write-offs. With the receipts they add up to paidCents. */
  credits: { clioId: number, date: string, cents: number, reason: string }[]
  /** The entries and other charges on the bill, in Clio's order. */
  lines: { clioId: number, type: 'time' | 'expense' | 'other', flatFee: boolean, date: string | null, description: string, amountCents: number }[]
  clioUpdatedAt: Date | null
}

interface EntryCounts { inClio: number, create: number, update: number, unchanged: number, skip: number }

export interface ImportSummary {
  time: EntryCounts & { addHours: number, addUnbilledHours: number, addUnbilledCents: number }
  expenses: EntryCounts & { addCents: number, addUnbilledCents: number, /** Expenses an earlier import filed as time, now moved. */ fromTime?: number }
  /** How many different Clio users the time belongs to; all of it is filed under the person importing. */
  timekeepers: number
  invoices: {
    inClio: number, create: number, update: number, unchanged: number, skip: number
    /** Drafts and bills awaiting approval in Clio; these are not copied. */
    notIssued: number
    /** Among the invoices copied this time: how many are unpaid and what they add up to. */
    unpaid: number
    outstandingCents: number
    paid: number
    void: number
    /** Among the invoices copied this time: payments and credits brought over one by one. */
    payments?: number
    credits?: number
    creditCents?: number
    /** Invoices whose payments in Clio did not add up to what Clio shows as paid; these show one amount instead. */
    lumped?: number
  }
  /** Time and expenses written off in Clio before billing; copied, and never offered for billing. */
  writtenOff?: number
  contacts: { inClio: number, create: number, link: number, update: number, unchanged: number, skip: number }
  matters: {
    inClio: number, create: number, update: number, unchanged: number, skip: number
    /** Matters getting an hourly rate this time, by where it came from; `none` have no rate anywhere in Clio. */
    rates?: { matter: number, time: number, usual: number, none: number }
  }
  parties: { add: number }
  notes: string[]
  /** Records left out, with the reason. Capped so the screen stays readable. */
  problems: { kind: 'contact' | 'matter' | 'time' | 'expense' | 'invoice', label: string, reason: string }[]
  problemCount: number
  samples: {
    contacts: { name: string, type: string, email: string | null, company: string | null }[]
    matters: { title: string, client: string, status: string }[]
  }
}

export interface ImportPlan {
  contacts: ContactStep[]
  matters: MatterStep[]
  parties: { matterClioId: number, contactClioId: number, role: string }[]
  time: TimeStep[]
  expenses: ExpenseStep[]
  invoices: InvoiceStep[]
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

const ORDER = ['contact', 'matter', 'invoice', 'time', 'expense']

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

  const existingMatters = await db.select({ id: matters.id, number: matters.number, clioId: matters.clioId, clioUpdatedAt: matters.clioUpdatedAt, hourlyRateCents: matters.hourlyRateCents }).from(matters)
  const matterByClioId = new Map(existingMatters.filter(e => e.clioId != null).map(e => [e.clioId!, e]))

  /** Clio sends money in dollars, as a number or as text. */
  const cents = (v: unknown) => {
    const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
    return Number.isFinite(n) ? Math.round(n * 100) : null
  }
  // What each matter's latest hourly time entry was billed at, and the usual rate of whoever keeps most of the time.
  const lastRate = new Map<number, number>()
  const lastRateDay = new Map<number, string>()
  const entriesBy = new Map<number, number>()
  for (const a of data.activities ?? []) {
    const type = String(a.type ?? '').toLowerCase()
    if (type !== '' && !type.startsWith('time')) continue
    if (a.user?.id) entriesBy.set(a.user.id, (entriesBy.get(a.user.id) ?? 0) + 1)
    const rate = cents(a.price)
    const day = asDay(a.date)
    if (!a.matter?.id || a.flat_rate || !rate || rate <= 0 || !day) continue
    if (day >= (lastRateDay.get(a.matter.id) ?? '')) {
      lastRateDay.set(a.matter.id, day)
      lastRate.set(a.matter.id, rate)
    }
  }
  const withRate = (data.users ?? []).filter(u => (cents(u.rate) ?? 0) > 0 && u.enabled !== false)
  const busiest = [...entriesBy].sort((x, y) => y[1] - x[1])[0]?.[0]
  const usualRate = cents(withRate.find(u => u.id === busiest)?.rate) ?? (withRate.length === 1 ? cents(withRate[0]!.rate) : null) ?? null

  // Once the firm has a standard rate, a matter here with no rate of its own is following it, not missing one.
  const hasStandard = (await standardRateCents(db)) != null

  const matterSteps: MatterStep[] = []
  const knownMatters = new Map<number, MatterStep>()
  for (const m of data.matters) {
    // Clio's "number" is the client and matter name run together. It is only used to name the matter in messages.
    const clioName = clean(m.display_number) ?? `Clio matter ${m.id}`
    const label = [clioName, clean(m.description)].filter(Boolean).join(' · ')
    const skip = (reason: string) => problems.push({ kind: 'matter', label: cut(label, 90), reason })
    if (!m.client?.id) { skip('It has no client in Clio.'); continue }
    if (!known.has(m.client.id)) { skip(`Its client${clean(m.client.name) ? ` (${clean(m.client.name)})` : ''} is not among the contacts Clio sent.`); continue }
    const linked = matterByClioId.get(m.id)

    const status = statusFor(m.status)!
    const clioUpdatedAt = asDate(m.updated_at)
    const flat = String(m.billing_method ?? '').toLowerCase().startsWith('flat')
    // The rate: the one agreed for the matter, else what its latest time entry was billed at, else the usual rate.
    const custom = (m.custom_rate?.rates ?? []).map(r => cents(r.rate)).find(c => c != null && c > 0) ?? null
    const customIsFlat = /flat/i.test(String(m.custom_rate?.type ?? ''))
    const fromMatter = customIsFlat ? null : custom
    const fromTime = lastRate.get(m.id) ?? null
    const hourlyRateCents = fromMatter ?? fromTime ?? usualRate
    const rateFrom = fromMatter ? 'matter' as const : fromTime ? 'time' as const : usualRate ? 'usual' as const : null
    const description = clean(m.description)
    const step: MatterStep = {
      clioId: m.id,
      action: !linked ? 'create' : isNewer(clioUpdatedAt, linked.clioUpdatedAt) ? 'update' : 'unchanged',
      existingId: linked?.id,
      clientClioId: m.client.id,
      title: description ? cut(description.split('\n')[0]!, 200) : cut(clioName, 200),
      statusId: status.id,
      practiceArea: clean(m.practice_area?.name),
      billingMode: flat ? 'flat_fee' : 'hourly',
      hourlyRateCents,
      rateFrom,
      flatFeeCents: customIsFlat || flat ? (customIsFlat ? custom : null) : null,
      fillsRate: hourlyRateCents != null && (!linked || (linked.hourlyRateCents == null && !hasStandard)),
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
  const existingTime = new Map((await db.select({ id: timeEntries.id, clioId: timeEntries.clioId, clioUpdatedAt: timeEntries.clioUpdatedAt, invoiceStatus: invoices.status })
    .from(timeEntries).leftJoin(invoices, eq(invoices.id, timeEntries.invoiceId)).where(isNotNull(timeEntries.clioId))).map(e => [e.clioId!, e]))
  const existingExpenses = new Map((await db.select({ id: expenses.id, clioId: expenses.clioId, clioUpdatedAt: expenses.clioUpdatedAt }).from(expenses).where(isNotNull(expenses.clioId))).map(e => [e.clioId!, e]))
  const timeSteps: TimeStep[] = []
  const expenseSteps: ExpenseStep[] = []
  const timekeepers = new Set<number>()
  const writtenOffIds = new Set(data.writtenOffIds ?? [])
  let writtenOffCount = 0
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
    const label = cut([day ?? 'No date', matter?.title, clean(a.note)].filter(Boolean).join(' · '), 90)
    const skip = (reason: string) => problems.push({ kind, label, reason })
    if (!a.matter?.id) { skip('It is not on a matter in Clio.'); continue }
    if (!matter) { skip('Its matter is not being copied.'); continue }
    if (!day) { skip('It has no date.'); continue }
    const clioUpdatedAt = asDate(a.updated_at)
    const writtenOff = writtenOffIds.has(a.id)
    if (writtenOff) writtenOffCount++
    // Written off before billing: kept for the record, and never offered for billing.
    const billable = a.non_billable !== true && !writtenOff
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
        writtenOff,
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
      writtenOff,
      clioUpdatedAt
    })
  }
  // Invoices
  const NOT_ISSUED = new Set(['draft', 'awaiting_approval', 'pending_approval', 'deleted'])
  const onBill = new Map<number, ClioActivity[]>()
  for (const a of data.activities ?? []) {
    if (!a.bill?.id) continue
    const list = onBill.get(a.bill.id) ?? []
    list.push(a)
    onBill.set(a.bill.id, list)
  }
  const timeByClio = new Map(timeSteps.map(s => [s.clioId, s]))
  const expenseByClio = new Map(expenseSteps.map(s => [s.clioId, s]))
  const mattersOfClient = new Map<number, number[]>()
  for (const m of knownMatters.values()) mattersOfClient.set(m.clientClioId, [...(mattersOfClient.get(m.clientClioId) ?? []), m.clioId])
  const existingInvoices = await db.select({
    id: invoices.id, number: invoices.number, clioId: invoices.clioId, clioUpdatedAt: invoices.clioUpdatedAt,
    // Money or a write-off recorded here means the invoice has moved on from Clio's copy.
    ownPayments: sql<number>`(select count(*)::int from payments p where p.invoice_id = "invoices"."id" and not p.from_clio) + (select count(*)::int from invoice_credits c where c.invoice_id = "invoices"."id" and c.clio_id is null)`
  }).from(invoices)
  const invoiceByClio = new Map(existingInvoices.filter(i => i.clioId != null).map(i => [i.clioId!, i]))
  const numberOwner = new Map(existingInvoices.filter(i => i.number).map(i => [i.number!, i.clioId]))
  const invoiceSteps: InvoiceStep[] = []
  const allocationsOn = new Map<number, ClioAllocation[]>()
  for (const a of data.allocations ?? []) {
    if (!a.bill?.id || a.voided_at) continue
    allocationsOn.set(a.bill.id, [...(allocationsOn.get(a.bill.id) ?? []), a])
  }
  let lumped = 0
  let notIssued = 0
  for (const b of data.bills ?? []) {
    const state = String(b.state ?? '').toLowerCase()
    if (NOT_ISSUED.has(state)) { notIssued++; continue }
    const label = cut([`Invoice ${clean(b.number) ?? b.id}`, clean(b.client?.name)].filter(Boolean).join(' · '), 90)
    const skip = (reason: string) => problems.push({ kind: 'invoice', label, reason })
    const entries = (onBill.get(b.id) ?? []).slice().sort((x, y) => String(x.date ?? '').localeCompare(String(y.date ?? '')) || x.id - y.id)

    // The matter: what Clio says, else the matter most of its entries are on, else the client's only matter.
    const tally = new Map<number, number>()
    for (const a of entries) if (a.matter?.id && knownMatters.has(a.matter.id)) tally.set(a.matter.id, (tally.get(a.matter.id) ?? 0) + 1)
    const fromEntries = [...tally].sort((x, y) => y[1] - x[1])[0]?.[0]
    const named = (b.matters ?? []).map(m => m.id).filter(id => knownMatters.has(id))
    const clientMatters = b.client?.id ? mattersOfClient.get(b.client.id) ?? [] : []
    const matterClioId = (named.length === 1 ? named[0] : undefined) ?? fromEntries ?? named[0] ?? (clientMatters.length === 1 ? clientMatters[0] : undefined)
    if (!matterClioId) { skip(clientMatters.length > 1 ? 'Clio does not say which of the client\'s matters it is for.' : 'Its matter is not being copied.'); continue }

    const totalCents = cents(b.total)
    if (totalCents == null || totalCents < 0) { skip('It has no total.'); continue }
    const issuedOn = asDay(b.issued_at) ?? asDay(b.due_at) ?? asDay(b.updated_at)
    if (!issuedOn) { skip('It has no date.'); continue }
    const status = state === 'void' || state === 'voided' ? 'void' as const : null
    const balance = cents(b.balance)
    const paidCents = status === 'void'
      ? 0
      : Math.min(totalCents, Math.max(0, balance != null ? totalCents - balance : state === 'paid' ? totalCents : cents(b.paid) ?? 0))

    const lines: InvoiceStep['lines'] = []
    for (const a of entries) {
      const t = timeByClio.get(a.id)
      const e = expenseByClio.get(a.id)
      const type = t ? 'time' as const : e ? 'expense' as const : 'other' as const
      const amountCents = e
        ? e.amountCents
        : cents(a.total) ?? (t ? Math.round(t.minutes * (t.rateCents ?? 0) / 60) : 0)
      if (type === 'other' && !amountCents) continue
      lines.push({ clioId: a.id, type, flatFee: a.flat_rate === true, date: asDay(a.date), description: cut(clean(a.note) ?? '', 4000), amountCents })
    }

    const linked = invoiceByClio.get(b.id)
    const clioUpdatedAt = asDate(b.updated_at)
    let number = clean(b.number) ?? `Clio-${b.id}`
    // A number already used here by a different invoice is kept apart rather than refused.
    if (numberOwner.has(number) && numberOwner.get(number) !== b.id) number = `${number}-C`
    numberOwner.set(number, b.id)
    // Payments and credits one by one, as long as they fit inside what Clio says is settled.
    const paidOn = asDay(b.paid_at) ?? asDay(b.updated_at) ?? issuedOn
    let receipts: InvoiceStep['receipts'] = []
    let credits: InvoiceStep['credits'] = []
    for (const a of (allocationsOn.get(b.id) ?? []).slice().sort((x, y) => String(x.date ?? '').localeCompare(String(y.date ?? '')) || x.id - y.id)) {
      const amount = cents(a.amount)
      if (!amount || amount <= 0) continue
      const date = asDay(a.date) ?? paidOn
      const note = cut(clean(a.description) ?? '', 500)
      if (/credit/i.test(String(a.parent?.type ?? ''))) credits.push({ clioId: a.id, date, cents: amount, reason: note || 'Credit note in Clio' })
      else {
        const fromTrust = /trust/i.test(`${a.source?.type ?? ''} ${a.source?.name ?? ''}`)
        receipts.push({ clioId: a.id, date, cents: amount, note: [fromTrust ? 'Paid from trust in Clio' : 'Paid in Clio', note].filter(Boolean).join(': ') })
      }
    }
    const itemized = receipts.reduce((n, r) => n + r.cents, 0) + credits.reduce((n, c) => n + c.cents, 0)
    if (itemized > paidCents) {
      // Clio's payments say more than Clio's balance does (a refund, say). The balance is what counts.
      if (status !== 'void') lumped++
      receipts = []
      credits = []
    }
    const rest = paidCents - receipts.reduce((n, r) => n + r.cents, 0) - credits.reduce((n, c) => n + c.cents, 0)
    if (rest > 0) receipts.push({ clioId: null, date: paidOn, cents: rest, note: 'Paid or credited in Clio' })

    invoiceSteps.push({
      clioId: b.id,
      action: !linked ? 'create' : linked.ownPayments > 0 ? 'kept' : isNewer(clioUpdatedAt, linked.clioUpdatedAt) ? 'update' : 'unchanged',
      existingId: linked?.id,
      matterClioId,
      number,
      status: status ?? (paidCents >= totalCents ? 'paid' : 'issued'),
      issuedOn,
      dueOn: asDay(b.due_at),
      totalCents,
      paidCents,
      paidOn,
      receipts,
      credits,
      lines,
      clioUpdatedAt
    })
  }
  const copied = invoiceSteps.filter(s => s.action === 'create' || s.action === 'update')
  const unpaidCopied = copied.filter(s => s.status === 'issued')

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
    invoices: {
      inClio: (data.bills ?? []).length,
      create: invoiceSteps.filter(s => s.action === 'create').length,
      update: invoiceSteps.filter(s => s.action === 'update').length,
      unchanged: invoiceSteps.filter(s => s.action === 'unchanged' || s.action === 'kept').length,
      skip: problems.filter(p => p.kind === 'invoice').length,
      notIssued,
      unpaid: unpaidCopied.length,
      outstandingCents: unpaidCopied.reduce((n, s) => n + s.totalCents - s.paidCents, 0),
      paid: copied.filter(s => s.status === 'paid').length,
      void: copied.filter(s => s.status === 'void').length,
      payments: copied.reduce((n, s) => n + s.receipts.length, 0),
      credits: copied.reduce((n, s) => n + s.credits.length, 0),
      creditCents: copied.reduce((n, s) => n + s.credits.reduce((m, c) => m + c.cents, 0), 0),
      lumped
    },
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
      skip: problems.filter(p => p.kind === 'matter').length,
      rates: {
        matter: matterSteps.filter(s => s.fillsRate && s.rateFrom === 'matter').length,
        time: matterSteps.filter(s => s.fillsRate && s.rateFrom === 'time').length,
        usual: matterSteps.filter(s => s.fillsRate && s.rateFrom === 'usual').length,
        none: matterSteps.filter(s => s.hourlyRateCents == null && !matterByClioId.get(s.clioId)?.hourlyRateCents).length
      }
    },
    parties: { add: parties.length },
    writtenOff: writtenOffCount,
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
        title: s.title,
        client: known.get(s.clientClioId)!.values.displayName,
        status: statusName.get(s.statusId) ?? ''
      }))
    }
  }
  return { contacts: contactSteps, matters: matterSteps, parties, time: timeSteps, expenses: expenseSteps, invoices: invoiceSteps, summary }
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

  // After "Start fresh": put back what ties a new copy of a contact to Confido, BILL and the bank rules.
  const madeContacts = plan.contacts.filter(s => s.action === 'create').map(s => s.clioId)
  for (const [clioId, c] of await takeCarried<CarriedContact>(tx, 'contact', madeContacts)) {
    await tx.update(contacts).set({ isVendor: c.isVendor, vendor1099: c.vendor1099, confidoClientId: c.confidoClientId, billVendorId: c.billVendorId, driveFolderId: c.driveFolderId ?? null })
      .where(eq(contacts.id, contactId.get(clioId)!))
  }
  for (const [clioId, r] of await takeCarried<{ ruleIds: string[] }>(tx, 'bank_rule_payee', madeContacts)) {
    if (r.ruleIds.length) await tx.update(bankRules).set({ payeeId: contactId.get(clioId)! }).where(and(inArray(bankRules.id, r.ruleIds), isNull(bankRules.payeeId)))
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
    title: s.title,
    clientId: contactId.get(s.clientClioId)!,
    statusId: s.statusId,
    practiceArea: s.practiceArea,
    openedOn: s.openedOn,
    closedOn: s.closedOn,
    clioUpdatedAt: s.clioUpdatedAt
  })
  // New matters take the next running numbers here, oldest first.
  const newMatters = plan.matters.filter(s => s.action === 'create').sort((a, b) => a.openedOn.localeCompare(b.openedOn) || a.clioId - b.clioId)
  // After "Start fresh" a matter takes back the number and Notion page it had; the rest take the next running numbers.
  const carried = await takeCarried<CarriedMatter>(tx, 'matter', newMatters.map(s => s.clioId))
  const taken = new Set((await tx.select({ number: matters.number }).from(matters)).map(m => m.number))
  for (const [clioId, c] of carried) {
    if (taken.has(c.number)) carried.delete(clioId)
    else taken.add(c.number)
  }
  const unnumbered = newMatters.filter(s => !carried.has(s.clioId))
  const numbers = await reserveMatterNumbers(tx, unnumbered.length)
  const numberFor = new Map(unnumbered.map((s, i) => [s.clioId, numbers[i]!]))
  for (const batch of chunks(newMatters)) {
    const rows = await tx.insert(matters)
      .values(batch.map((s) => {
        const c = carried.get(s.clioId)
        return {
          ...row(s), number: c?.number ?? numberFor.get(s.clioId)!, billingMode: s.billingMode, clioId: s.clioId,
          hourlyRateCents: s.hourlyRateCents, flatFeeCents: s.flatFeeCents,
          notionName: c?.notionName ?? null, notionPageId: c?.notionPageId ?? null, notionTag: c?.notionTag ?? null, driveFolderId: c?.driveFolderId ?? null
        }
      }))
      .returning({ id: matters.id, clioId: matters.clioId })
    for (const r of rows) matterId.set(r.clioId!, r.id)
  }
  for (const [clioId, r] of await takeCarried<{ emails: string[] }>(tx, 'capture_rule', newMatters.map(s => s.clioId))) {
    if (r.emails.length) await tx.insert(captureRules).values(r.emails.map(email => ({ email, matterId: matterId.get(clioId)! }))).onConflictDoNothing()
  }
  for (const s of plan.matters.filter(s => s.action === 'update')) {
    // Billing terms are left alone: a rate set here is never overwritten from Clio.
    await tx.update(matters).set({ ...row(s), updatedAt: now }).where(eq(matters.id, s.existingId!))
  }
  // A matter already here with no rate takes Clio's, whether or not anything else about it changed.
  for (const s of plan.matters.filter(s => s.existingId && s.fillsRate)) {
    await tx.update(matters).set({ hourlyRateCents: s.hourlyRateCents, updatedAt: now }).where(and(eq(matters.id, s.existingId!), isNull(matters.hourlyRateCents)))
  }
  for (const s of plan.matters.filter(s => s.existingId && s.flatFeeCents != null)) {
    await tx.update(matters).set({ flatFeeCents: s.flatFeeCents, updatedAt: now }).where(and(eq(matters.id, s.existingId!), isNull(matters.flatFeeCents)))
  }

  for (const batch of chunks(plan.parties)) {
    const values = batch
      .map(p => ({ matterId: matterId.get(p.matterClioId), contactId: contactId.get(p.contactClioId), role: p.role }))
      .filter((v): v is { matterId: string, contactId: string, role: string } => !!v.matterId && !!v.contactId)
    if (values.length) await tx.insert(matterContacts).values(values).onConflictDoNothing()
  }

  if (!plan.time.length && !plan.expenses.length && !plan.invoices.length) return
  if (!userId) throw new Error('Time and expenses need a user to be filed under')

  const timeRow = (s: ImportPlan['time'][number]) => ({
    matterId: matterId.get(s.matterClioId)!,
    workedOn: s.workedOn,
    minutes: s.minutes,
    description: s.description,
    billable: s.billable,
    rateCents: s.rateCents,
    billedInClio: s.billedInClio,
    writtenOff: s.writtenOff,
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
    writtenOff: s.writtenOff,
    clioUpdatedAt: s.clioUpdatedAt
  })
  for (const batch of chunks(plan.expenses.filter(s => s.action === 'create'))) {
    await tx.insert(expenses).values(batch.map(s => ({ ...expenseRow(s), userId, clioId: s.clioId })))
  }
  for (const s of plan.expenses.filter(s => s.action === 'update')) {
    const [row] = await tx.update(expenses).set({ ...expenseRow(s), updatedAt: now }).where(eq(expenses.id, s.existingId!)).returning()
    if (row) await syncBillFromClio(tx, row)
  }

  // Invoices. Lines are written once, when the invoice is first copied; later imports
  // only bring the total, what has been paid and the status up to date.
  const todo = plan.invoices.filter(s => s.action === 'create' || s.action === 'update')
  if (!todo.length) return
  const wanted = (type: 'time' | 'expense') => todo.filter(s => s.action === 'create').flatMap(s => s.lines.filter(l => l.type === type).map(l => l.clioId))
  const timeRows = new Map<number, { id: string, minutes: number, rateCents: number | null }>()
  for (const ids of chunks(wanted('time'))) {
    for (const r of await tx.select({ id: timeEntries.id, clioId: timeEntries.clioId, minutes: timeEntries.minutes, rateCents: timeEntries.rateCents }).from(timeEntries).where(inArray(timeEntries.clioId, ids))) timeRows.set(r.clioId!, r)
  }
  const expenseRows = new Map<number, string>()
  for (const ids of chunks(wanted('expense'))) {
    for (const r of await tx.select({ id: expenses.id, clioId: expenses.clioId }).from(expenses).where(inArray(expenses.clioId, ids))) expenseRows.set(r.clioId!, r.id)
  }

  for (const s of todo) {
    const mId = matterId.get(s.matterClioId)!
    const [matter] = await tx.select({ clientId: matters.clientId }).from(matters).where(eq(matters.id, mId)).limit(1)
    const head = { number: s.number, matterId: mId, clientId: matter!.clientId, issuedOn: s.issuedOn, dueOn: s.dueOn, clioUpdatedAt: s.clioUpdatedAt, updatedAt: now }
    let id = s.existingId
    if (!id) {
      const [made] = await tx.insert(invoices).values({ ...head, status: 'issued', clioId: s.clioId, createdBy: userId }).returning({ id: invoices.id })
      id = made!.id
      const rows = s.lines.map((l) => {
        const t = l.type === 'time' ? timeRows.get(l.clioId) : undefined
        const e = l.type === 'expense' ? expenseRows.get(l.clioId) : undefined
        return {
          invoiceId: id!,
          kind: t ? 'time' as const : e ? 'expense' as const : l.flatFee ? 'flat_fee' as const : 'adjustment' as const,
          timeEntryId: t?.id ?? null,
          expenseId: e ?? null,
          date: l.date,
          description: l.description,
          minutes: t?.minutes ?? null,
          rateCents: t?.rateCents ?? null,
          amountCents: l.amountCents
        }
      })
      for (const batch of chunks(rows)) await tx.insert(invoiceLines).values(batch)
      const timeIds = rows.map(r => r.timeEntryId).filter((x): x is string => !!x)
      const expenseIds = rows.map(r => r.expenseId).filter((x): x is string => !!x)
      for (const ids of chunks(timeIds)) await tx.update(timeEntries).set({ invoiceId: id, billedInClio: true }).where(inArray(timeEntries.id, ids))
      for (const ids of chunks(expenseIds)) await tx.update(expenses).set({ invoiceId: id, billedInClio: true }).where(inArray(expenses.id, ids))
    }
    else {
      await tx.update(invoices).set({ ...head, status: 'issued', voidReason: null }).where(eq(invoices.id, id))
    }

    // One line makes the invoice add up to Clio's total: discounts, tax, interest and anything not itemized.
    await tx.delete(invoiceLines).where(and(eq(invoiceLines.invoiceId, id), eq(invoiceLines.clioBalancing, true)))
    const [itemized] = await tx.select({ cents: sql<number>`coalesce(sum(${invoiceLines.amountCents}), 0)::int`, n: sql<number>`count(*)::int` }).from(invoiceLines).where(eq(invoiceLines.invoiceId, id))
    const gap = s.totalCents - (itemized?.cents ?? 0)
    if (gap !== 0) {
      await tx.insert(invoiceLines).values({
        invoiceId: id, kind: 'adjustment', clioBalancing: true, date: s.issuedOn, amountCents: gap,
        description: itemized?.n ? 'Other charges, discounts and adjustments on the Clio bill' : 'Billed in Clio'
      })
    }
    // Clio's payments and credits replace the ones copied last time. A payment Clio has since moved to another bill moves here too.
    await tx.delete(payments).where(and(eq(payments.invoiceId, id), eq(payments.fromClio, true)))
    await tx.delete(invoiceCredits).where(and(eq(invoiceCredits.invoiceId, id), isNotNull(invoiceCredits.clioId)))
    const receiptIds = s.receipts.map(r => r.clioId).filter((x): x is number => x != null)
    const movedFrom = new Set<string>()
    if (receiptIds.length) for (const r of await tx.delete(payments).where(inArray(payments.clioId, receiptIds)).returning({ invoiceId: payments.invoiceId })) movedFrom.add(r.invoiceId)
    if (s.credits.length) for (const r of await tx.delete(invoiceCredits).where(inArray(invoiceCredits.clioId, s.credits.map(c => c.clioId))).returning({ invoiceId: invoiceCredits.invoiceId })) movedFrom.add(r.invoiceId)
    for (const other of movedFrom) await recalcInvoice(tx, other)
    if (s.receipts.length) {
      await tx.insert(payments).values(s.receipts.map(r => ({ invoiceId: id!, receivedOn: r.date, amountCents: r.cents, method: 'other' as const, notes: r.note, fromClio: true, clioId: r.clioId, createdBy: userId })))
    }
    if (s.credits.length) {
      await tx.insert(invoiceCredits).values(s.credits.map(c => ({ invoiceId: id!, creditedOn: c.date, amountCents: c.cents, reason: c.reason, clioId: c.clioId, createdBy: userId })))
    }
    await recalcInvoice(tx, id)
    if (s.status === 'void') await tx.update(invoices).set({ status: 'void', voidReason: 'Void in Clio' }).where(eq(invoices.id, id))
  }
}
