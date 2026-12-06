import { and, asc, eq, ilike, inArray, isNotNull, or } from 'drizzle-orm'
import { contacts, invoiceRecipients, matterContacts, matters } from '../db/schema'
import { parseAddresses, type RecipientInput } from '#shared/invoiceSettings'

type Db = ReturnType<typeof import('./db').createDb>

/** Whose list: a client's (all their matters) or one matter's (in place of the client's). */
export type RecipientOwner = { clientId: string } | { matterId: string }

export interface RecipientRow {
  contactId: string | null
  /** The contact's name, or null for a typed address. */
  name: string | null
  /** The address used now: the contact's current one, or the typed one. Null when the contact has none. */
  email: string | null
  cc: boolean
}

/** Where an invoice's addresses came from. */
export type RecipientSource = 'matter' | 'client' | 'contact'

export interface Recipients {
  to: string[]
  cc: string[]
  source: RecipientSource
}

const ownerWhere = (o: RecipientOwner) => 'clientId' in o ? eq(invoiceRecipients.clientId, o.clientId) : eq(invoiceRecipients.matterId, o.matterId)

/** One saved list, in order, with each contact's current address. */
export async function loadRecipientList(db: Db, owner: RecipientOwner): Promise<RecipientRow[]> {
  const rows = await db.select({
    contactId: invoiceRecipients.contactId,
    typed: invoiceRecipients.email,
    name: contacts.displayName,
    contactEmail: contacts.email,
    cc: invoiceRecipients.cc
  }).from(invoiceRecipients)
    .leftJoin(contacts, eq(contacts.id, invoiceRecipients.contactId))
    .where(ownerWhere(owner))
    .orderBy(asc(invoiceRecipients.sort))
  return rows.map(r => ({
    contactId: r.contactId,
    name: r.contactId ? r.name : null,
    email: r.contactId ? (parseAddresses(r.contactEmail ?? '')?.[0] ?? null) : r.typed,
    cc: r.cc
  }))
}

/** Replaces a list. An empty list removes it, so the matter goes back to the client's list (or the client to the default). */
export async function saveRecipientList(db: Db, owner: RecipientOwner, rows: RecipientInput[]) {
  const seen = new Set<string>()
  const clean: RecipientInput[] = []
  for (const r of rows) {
    const key = r.contactId ?? `@${r.email!.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    clean.push(r.contactId ? { contactId: r.contactId, cc: r.cc } : { email: r.email!.toLowerCase(), cc: r.cc })
  }
  await db.transaction(async (tx) => {
    await tx.delete(invoiceRecipients).where(ownerWhere(owner))
    if (!clean.length) return
    await tx.insert(invoiceRecipients).values(clean.map((r, sort) => ({
      ...('clientId' in owner ? { clientId: owner.clientId } : { matterId: owner.matterId }),
      contactId: r.contactId ?? null,
      email: r.contactId ? null : r.email!,
      cc: r.cc,
      sort
    })))
  })
}

/** Turns a list into To and Cc. When nobody on it is addressed, the copied people are addressed instead. */
export function splitRecipients(rows: RecipientRow[]): { to: string[], cc: string[] } {
  const to: string[] = []
  const cc: string[] = []
  for (const r of rows) {
    if (!r.email) continue
    const list = r.cc ? cc : to
    if (!to.includes(r.email) && !cc.includes(r.email)) list.push(r.email)
  }
  for (const a of to) if (cc.includes(a)) cc.splice(cc.indexOf(a), 1)
  return to.length ? { to, cc } : { to: cc, cc: [] }
}

/**
 * Who an invoice email goes to: the matter's own list if it has one, else the
 * client's list, else (as before lists existed) the client's own address or the
 * people on the matter whose role mentions billing.
 */
export async function recipientsForMatter(db: Db, m: { matterId: string, clientId: string, clientEmail: string | null }): Promise<Recipients> {
  for (const [source, owner] of [['matter', { matterId: m.matterId }], ['client', { clientId: m.clientId }]] as const) {
    const rows = await loadRecipientList(db, owner)
    if (!rows.length) continue
    const split = splitRecipients(rows)
    if (split.to.length) return { ...split, source }
  }
  const own = m.clientEmail ? parseAddresses(m.clientEmail) : null
  if (own?.length) return { to: own, cc: [], source: 'contact' }
  const billing = await db.select({ email: contacts.email }).from(matterContacts)
    .innerJoin(contacts, eq(contacts.id, matterContacts.contactId))
    .where(and(eq(matterContacts.matterId, m.matterId), ilike(matterContacts.role, '%bill%'), isNotNull(contacts.email)))
  return { to: [...new Set(billing.flatMap(b => parseAddresses(b.email ?? '') ?? []))], cc: [], source: 'contact' }
}

export interface RecipientCandidate {
  contactId: string
  name: string
  email: string
  /** Why they are offered: "Client", a job title, or their role on a matter. */
  note: string | null
}

/**
 * People worth offering when building a list: the client, people at the client
 * company, and everyone named on the client's matters (or on the one matter),
 * when they have an address.
 */
export async function recipientCandidates(db: Db, clientId: string, matterId?: string): Promise<RecipientCandidate[]> {
  const out = new Map<string, RecipientCandidate>()
  const add = (c: { id: string, displayName: string, email: string | null }, note: string | null) => {
    const email = parseAddresses(c.email ?? '')?.[0]
    if (!email || out.has(c.id)) return
    out.set(c.id, { contactId: c.id, name: c.displayName, email, note })
  }
  const people = await db.select({ id: contacts.id, displayName: contacts.displayName, email: contacts.email, jobTitle: contacts.jobTitle })
    .from(contacts)
    .where(and(or(eq(contacts.id, clientId), eq(contacts.companyId, clientId)), eq(contacts.archived, false)))
    .orderBy(asc(contacts.displayName))
  const client = people.find(p => p.id === clientId)
  if (client) add(client, 'Client')
  for (const p of people) add(p, p.jobTitle)

  const matterIds = matterId
    ? [matterId]
    : (await db.select({ id: matters.id }).from(matters).where(eq(matters.clientId, clientId))).map(m => m.id)
  if (matterIds.length) {
    const parties = await db.select({ id: contacts.id, displayName: contacts.displayName, email: contacts.email, role: matterContacts.role })
      .from(matterContacts)
      .innerJoin(contacts, eq(contacts.id, matterContacts.contactId))
      .where(inArray(matterContacts.matterId, matterIds))
      .orderBy(asc(contacts.displayName))
    for (const p of parties) add(p, p.role)
  }
  return [...out.values()]
}
