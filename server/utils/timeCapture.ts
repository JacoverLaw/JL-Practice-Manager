import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm'
import { captureItems, captureRules, contacts, matterContacts, matterStatuses, matters, timeEntries } from '../db/schema'
import {
  GENERIC_DOMAINS, addDays, cleanSubject, domainOf, firmDay, groupDrafts, parseAddressList, startOfFirmDay,
  type CaptureAcceptInput, type CaptureItemView, type CaptureOptions, type CapturedSource, type DraftEntry, type Person
} from '#shared/timeCapture'
import type { GoogleApi } from './google'
import { defaultRateCents, requireMatter } from './time'

import { ledgerFail as fail } from './ledger'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Most messages read in one go; a very busy fortnight stops here. */
const MAX_MESSAGES = 600

// ── Reading Google ─────────────────────────────────────────────────────────

/** The firm's own addresses: the connected account, and its domain unless it is a free mail provider. */
export function ownFilter(account: string | null) {
  const me = (account ?? '').toLowerCase()
  const myDomain = me.includes('@') ? domainOf(me) : ''
  const firmDomain = myDomain && !GENERIC_DOMAINS.has(myDomain) ? myDomain : ''
  return (email: string) => email === me || (!!firmDomain && domainOf(email) === firmDomain)
}

/** Whether the skip list (addresses and @domains) covers this address. */
export function skipFilter(skip: string[]) {
  const set = new Set(skip.map(s => s.trim().toLowerCase()).filter(Boolean))
  return (email: string) => set.has(email) || set.has(`@${domainOf(email)}`) || set.has(domainOf(email))
}

async function inBatches<T, R>(list: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < list.length; i += size) out.push(...await Promise.all(list.slice(i, i + size).map(fn)))
  return out
}

/** Sent mail between two firm days (inclusive), as sources. Mail only to the firm itself is left out. */
export async function readSentMail(api: GoogleApi, from: string, to: string, opts: { isOwn: (e: string) => boolean, isSkipped: (e: string) => boolean }): Promise<CapturedSource[]> {
  const after = Math.floor(startOfFirmDay(from).getTime() / 1000)
  const before = Math.floor(startOfFirmDay(addDays(to, 1)).getTime() / 1000)
  const ids: string[] = []
  let pageToken: string | undefined
  do {
    const page = await api<{ messages?: { id: string }[], nextPageToken?: string }>('/gmail/v1/users/me/messages', {
      q: `in:sent after:${after} before:${before}`, maxResults: 100, pageToken
    })
    ids.push(...(page.messages ?? []).map(m => m.id))
    pageToken = page.nextPageToken
  } while (pageToken && ids.length < MAX_MESSAGES)

  const messages = await inBatches(ids.slice(0, MAX_MESSAGES), 10, id => api<GmailMessage>(`/gmail/v1/users/me/messages/${encodeURIComponent(id)}`, {
    format: 'metadata', metadataHeaders: ['To', 'Cc', 'Bcc', 'Subject']
  }))
  const out: CapturedSource[] = []
  for (const m of messages) {
    if (m.labelIds?.includes('DRAFT')) continue
    const header = (name: string) => m.payload?.headers?.find(h => h.name.toLowerCase() === name.toLowerCase())?.value ?? ''
    const people = [...parseAddressList(header('To')), ...parseAddressList(header('Cc')), ...parseAddressList(header('Bcc'))]
      .filter((p, i, all) => all.findIndex(q => q.email === p.email) === i)
      .filter(p => !opts.isOwn(p.email))
    if (!people.length) continue
    if (people.every(p => opts.isSkipped(p.email))) continue
    out.push({
      source: 'gmail',
      externalId: m.id,
      occurredAt: new Date(Number(m.internalDate)),
      subject: header('Subject').slice(0, 500),
      snippet: decodeEntities(m.snippet ?? '').slice(0, 300),
      people: people.filter(p => !opts.isSkipped(p.email)),
      durationMinutes: null
    })
  }
  return out
}

interface GmailMessage {
  id: string
  internalDate: string
  snippet?: string
  labelIds?: string[]
  payload?: { headers?: { name: string, value: string }[] }
}

interface CalendarEvent {
  id: string
  status?: string
  summary?: string
  description?: string
  eventType?: string
  hangoutLink?: string
  conferenceData?: unknown
  location?: string
  start?: { dateTime?: string, date?: string }
  end?: { dateTime?: string, date?: string }
  attendees?: { email?: string, displayName?: string, self?: boolean, resource?: boolean, responseStatus?: string }[]
}

/** Calendar events that have finished, between two firm days (inclusive). All-day, declined and out-of-office events are left out. */
export async function readCalendar(api: GoogleApi, from: string, to: string, opts: { isOwn: (e: string) => boolean, isSkipped: (e: string) => boolean, now?: Date }): Promise<CapturedSource[]> {
  const now = opts.now ?? new Date()
  const events: CalendarEvent[] = []
  let pageToken: string | undefined
  do {
    const page = await api<{ items?: CalendarEvent[], nextPageToken?: string }>('/calendar/v3/calendars/primary/events', {
      timeMin: startOfFirmDay(from).toISOString(),
      timeMax: startOfFirmDay(addDays(to, 1)).toISOString(),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 250,
      pageToken
    })
    events.push(...(page.items ?? []))
    pageToken = page.nextPageToken
  } while (pageToken && events.length < MAX_MESSAGES)

  const out: CapturedSource[] = []
  for (const e of events) {
    if (e.status === 'cancelled' || !e.start?.dateTime || !e.end?.dateTime) continue
    if (e.eventType && e.eventType !== 'default' && e.eventType !== 'fromGmail') continue
    if (e.attendees?.find(a => a.self)?.responseStatus === 'declined') continue
    const start = new Date(e.start.dateTime)
    const end = new Date(e.end.dateTime)
    if (end > now) continue
    const minutes = Math.round((end.getTime() - start.getTime()) / 60_000)
    if (minutes <= 0 || minutes > 1440) continue
    const people: Person[] = (e.attendees ?? [])
      .filter(a => !a.self && !a.resource && a.email && !opts.isOwn(a.email.toLowerCase()))
      .map(a => ({ email: a.email!.toLowerCase(), name: a.displayName?.trim() || null }))
    if (people.length && people.every(p => opts.isSkipped(p.email))) continue
    const title = (e.summary ?? '').trim()
    out.push({
      source: 'calendar',
      externalId: e.id,
      occurredAt: start,
      subject: title.slice(0, 500),
      snippet: (e.location ?? '').slice(0, 300),
      people: people.filter(p => !opts.isSkipped(p.email)),
      durationMinutes: minutes,
      isCall: !!(e.hangoutLink || e.conferenceData) || /\b(call|zoom|teams|phone|meet|webex)\b/i.test(`${title} ${e.location ?? ''}`)
    })
  }
  return out
}

function decodeEntities(s: string) {
  return s.replace(/&#39;/g, '\'').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

// ── Matching to matters ────────────────────────────────────────────────────

/** Everything needed to match items to matters, loaded once per run. */
export async function loadMatchContext(db: Db | Tx) {
  const matterRows = await db.select({
    id: matters.id, number: matters.number, title: matters.title, clientId: matters.clientId,
    clientReference: matters.clientReference, closed: matterStatuses.isClosed
  }).from(matters).innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
  const contactRows = await db.select({ id: contacts.id, email: contacts.email, companyId: contacts.companyId, displayName: contacts.displayName })
    .from(contacts).where(isNotNull(contacts.email))
  const links = await db.select().from(matterContacts)
  const rules = await db.select().from(captureRules)
  const recent = await db.select({ matterId: timeEntries.matterId, last: sql<string>`max(${timeEntries.workedOn})` })
    .from(timeEntries).groupBy(timeEntries.matterId)

  const byEmail = new Map<string, typeof contactRows>()
  const byDomain = new Map<string, typeof contactRows>()
  for (const c of contactRows) {
    // A contact's email field sometimes holds more than one address.
    for (const email of (c.email ?? '').toLowerCase().split(/[\s,;]+/).filter(e => e.includes('@'))) {
      byEmail.set(email, [...(byEmail.get(email) ?? []), c])
      const d = domainOf(email)
      if (!GENERIC_DOMAINS.has(d)) byDomain.set(d, [...(byDomain.get(d) ?? []), c])
    }
  }
  const mattersByClient = new Map<string, typeof matterRows>()
  for (const m of matterRows) mattersByClient.set(m.clientId, [...(mattersByClient.get(m.clientId) ?? []), m])
  const linksByContact = new Map<string, typeof links>()
  for (const l of links) linksByContact.set(l.contactId, [...(linksByContact.get(l.contactId) ?? []), l])

  return {
    matters: new Map(matterRows.map(m => [m.id, m])),
    byNumber: new Map(matterRows.map(m => [m.number, m])),
    byEmail, byDomain, mattersByClient, linksByContact,
    rules: new Map(rules.map(r => [r.email, r.matterId])),
    lastWorked: new Map(recent.map(r => [r.matterId, r.last]))
  }
}
export type MatchContext = Awaited<ReturnType<typeof loadMatchContext>>

const TITLE_NOISE = new Set(['general', 'llc', 'inc', 'ltd', 'the', 'and', 'for', 'renewals', 'renewal', 'trademark', 'trademarks', 'matters', 'matter', 'legal', 'compliance', 'corp', 'company', 'holdings'])
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !TITLE_NOISE.has(w))

export interface Match { matterId: string | null, reason: string | null, alternatives: string[] }

/**
 * Picks the matter an email or meeting most likely belongs to. Strongest first:
 * a matter number in the subject, an address the user put on a matter before,
 * the client's file reference, then who it was with (a matter's client or a
 * contact on it, or someone at the same company), with words from the matter
 * title and recent work on it breaking ties. Too weak a match is left for the user.
 */
export function matchItem(ctx: MatchContext, item: Pick<CapturedSource, 'subject' | 'people'>): Match {
  const score = new Map<string, number>()
  const why = new Map<string, string>()
  const add = (matterId: string, points: number, reason: string) => {
    const before = score.get(matterId) ?? 0
    score.set(matterId, before + points)
    // Keep the reason behind the biggest single contribution.
    if (!why.has(matterId) || points >= 40) why.set(matterId, reason)
  }
  const subject = cleanSubject(item.subject)
  const lower = subject.toLowerCase()

  for (const m of subject.matchAll(/\b(\d{4}-\d{4})\b/g)) {
    const matter = ctx.byNumber.get(m[1]!)
    if (matter) add(matter.id, 200, `Matter number ${matter.number} in the subject`)
  }
  for (const p of item.people) {
    const ruled = ctx.rules.get(p.email)
    if (ruled && ctx.matters.has(ruled)) add(ruled, 60, `You put ${p.name || p.email} on this matter before`)
  }
  for (const m of ctx.matters.values()) {
    const ref = (m.clientReference ?? '').trim().toLowerCase()
    if (ref.length >= 4 && lower.includes(ref)) add(m.id, 80, `Client reference ${m.clientReference} in the subject`)
  }

  const viaContacts = (found: { id: string, companyId: string | null, displayName: string }[], who: string, weight: number) => {
    for (const c of found) {
      for (const m of ctx.mattersByClient.get(c.id) ?? []) add(m.id, 50 * weight, `${who} is the client`)
      if (c.companyId) for (const m of ctx.mattersByClient.get(c.companyId) ?? []) add(m.id, 45 * weight, `${who} works for the client`)
      for (const l of ctx.linksByContact.get(c.id) ?? []) add(l.matterId, 40 * weight, `${who} is ${/^[aeiou]/i.test(l.role) ? 'an' : 'a'} ${l.role.toLowerCase()} on this matter`)
    }
  }
  for (const p of item.people) {
    const exact = ctx.byEmail.get(p.email)
    if (exact?.length) {
      viaContacts(exact, p.name || exact[0]!.displayName || p.email, 1)
      continue
    }
    const d = domainOf(p.email)
    const sameCompany = GENERIC_DOMAINS.has(d) ? undefined : ctx.byDomain.get(d)
    if (sameCompany?.length) viaContacts(sameCompany, `Someone at ${d}`, 0.5)
  }

  // Tie-breakers, only among matters already in the running.
  const subjectWords = new Set(words(subject))
  for (const [id, points] of score) {
    const m = ctx.matters.get(id)!
    const shared = words(m.title).filter(w => subjectWords.has(w)).length
    let bonus = shared * 15 + (m.closed ? -30 : 5)
    const last = ctx.lastWorked.get(id)
    if (last) bonus += Math.max(0, 5 - Math.floor((Date.now() - Date.parse(last)) / (30 * 86_400_000)))
    score.set(id, points + bonus)
  }

  const ranked = [...score].sort((a, b) => b[1] - a[1])
  const best = ranked[0]
  if (!best || best[1] < 20) return { matterId: null, reason: null, alternatives: ranked.slice(0, 5).map(r => r[0]) }
  return { matterId: best[0], reason: why.get(best[0]) ?? null, alternatives: ranked.slice(1, 6).map(r => r[0]) }
}

/** How the description should name who an item was with: "client" when any of them is the matter's client or works for it. */
export function whoFor(ctx: MatchContext, matterId: string | null, people: Person[]): string {
  const matter = matterId ? ctx.matters.get(matterId) : undefined
  if (matter) {
    for (const p of people) {
      for (const c of ctx.byEmail.get(p.email) ?? []) {
        if (c.id === matter.clientId || c.companyId === matter.clientId) return 'client'
        if ((ctx.linksByContact.get(c.id) ?? []).some(l => l.matterId === matter.id && /client/i.test(l.role))) return 'client'
      }
      // Someone new at the client's own company domain is still the client.
      const d = domainOf(p.email)
      if (!GENERIC_DOMAINS.has(d) && (ctx.byDomain.get(d) ?? []).some(c => c.id === matter.clientId || c.companyId === matter.clientId)) return 'client'
    }
  }
  const first = people[0]
  if (!first) return 'client'
  const contact = ctx.byEmail.get(first.email)?.[0]
  const name = contact?.displayName || first.name || first.email
  return people.length > 1 ? `${name} and others` : name
}

// ── Running a capture ──────────────────────────────────────────────────────

/**
 * Reads the days asked for and stores what was found. Items already turned into
 * time or dismissed are left alone; ones still waiting are matched again, so a
 * contact or matter added since is picked up.
 */
export async function captureDays(db: Db, api: GoogleApi, range: { from: string, to: string }, settings: { account: string | null, options: CaptureOptions, now?: Date }) {
  const isOwn = ownFilter(settings.account)
  const isSkipped = skipFilter(settings.options.skip)
  const sources: CapturedSource[] = []
  if (settings.options.gmail) sources.push(...await readSentMail(api, range.from, range.to, { isOwn, isSkipped }))
  if (settings.options.calendar) sources.push(...await readCalendar(api, range.from, range.to, { isOwn, isSkipped, now: settings.now }))

  const ctx = await loadMatchContext(db)
  let stored = 0
  for (const s of sources) {
    const match = matchItem(ctx, s)
    // A meeting with nobody from outside and nothing tying it to a matter is a personal block.
    if (s.source === 'calendar' && !s.people.length && !match.matterId) continue
    const values = {
      source: s.source,
      externalId: s.externalId,
      occurredAt: s.occurredAt,
      workedOn: firmDay(s.occurredAt),
      subject: s.subject,
      snippet: s.snippet,
      people: s.people,
      durationMinutes: s.durationMinutes,
      isCall: !!s.isCall,
      matterId: match.matterId,
      matchReason: match.reason,
      alternatives: match.alternatives
    }
    const { source: _s, externalId: _e, ...changes } = values
    const rows = await db.insert(captureItems).values(values)
      .onConflictDoUpdate({
        target: [captureItems.source, captureItems.externalId],
        set: { ...changes, updatedAt: new Date() },
        setWhere: sql`${captureItems.status} = 'pending'`
      }).returning({ id: captureItems.id })
    stored += rows.length
  }
  return { read: sources.length, stored }
}

/** Waiting items in a stretch of days, grouped into draft entries, with time already logged on those days. */
export async function listDrafts(db: Db | Tx, range: { from: string, to: string }) {
  const rows = await db.select().from(captureItems)
    .where(and(eq(captureItems.status, 'pending'), gte(captureItems.workedOn, range.from), lte(captureItems.workedOn, range.to)))
    .orderBy(asc(captureItems.occurredAt))
  const ctx = await loadMatchContext(db)
  const items: CaptureItemView[] = rows.map(r => ({
    id: r.id,
    source: r.source,
    occurredAt: r.occurredAt.toISOString(),
    workedOn: r.workedOn,
    subject: r.subject,
    snippet: r.snippet,
    people: r.people,
    durationMinutes: r.durationMinutes,
    isCall: r.isCall,
    matterId: r.matterId && ctx.matters.has(r.matterId) ? r.matterId : null,
    who: whoFor(ctx, r.matterId, r.people),
    reason: r.matchReason,
    alternatives: r.alternatives.filter(id => ctx.matters.has(id))
  }))
  const drafts: DraftEntry[] = groupDrafts(items)

  // Time already on those days, so a draft can fill in a timer entry instead of doubling it.
  const logged = await db.select({
    id: timeEntries.id, matterId: timeEntries.matterId, workedOn: timeEntries.workedOn,
    minutes: timeEntries.minutes, description: timeEntries.description, invoiceId: timeEntries.invoiceId
  }).from(timeEntries)
    .where(and(gte(timeEntries.workedOn, range.from), lte(timeEntries.workedOn, range.to)))
    .orderBy(desc(timeEntries.createdAt))
  const accepted = await db.select({ day: captureItems.workedOn, n: sql<number>`count(*)::int` }).from(captureItems)
    .where(and(eq(captureItems.status, 'accepted'), gte(captureItems.workedOn, range.from), lte(captureItems.workedOn, range.to)))
    .groupBy(captureItems.workedOn)

  return {
    items,
    drafts,
    logged: logged.filter(e => !e.invoiceId).map(({ invoiceId: _i, ...e }) => e),
    acceptedCount: accepted.reduce((n, r) => n + r.n, 0)
  }
}

/**
 * Turns a draft into time: a new entry, or the text added to an entry already
 * logged that day (a timer, say), whose hours stay as they are. Putting the
 * draft on a different matter than suggested teaches the addresses involved.
 */
export async function acceptDraft(tx: Tx, userId: string, input: CaptureAcceptInput) {
  const items = await tx.select().from(captureItems).where(inArray(captureItems.id, input.itemIds)).for('update')
  if (items.length !== input.itemIds.length || items.some(i => i.status !== 'pending')) {
    throw fail(409, 'Some of these were already turned into time or dismissed. Refresh and try again.')
  }
  const matter = await requireMatter(tx, input.matterId)

  let entryId: string
  let before: typeof timeEntries.$inferSelect | null = null
  if (input.intoEntryId) {
    const [entry] = await tx.select().from(timeEntries).where(eq(timeEntries.id, input.intoEntryId)).for('update')
    if (!entry) throw fail(400, 'That time entry no longer exists')
    if (entry.invoiceId || entry.billedInClio) throw fail(409, 'That time entry is already billed, so it cannot be changed')
    before = entry
    const description = entry.description.trim() ? `${entry.description.trim().replace(/[.;]\s*$/, '')}; ${input.description}` : input.description
    await tx.update(timeEntries).set({ description, matterId: input.matterId, updatedAt: new Date() }).where(eq(timeEntries.id, entry.id))
    entryId = entry.id
  }
  else {
    const [row] = await tx.insert(timeEntries).values({
      matterId: input.matterId,
      userId,
      workedOn: input.workedOn,
      minutes: input.minutes,
      description: input.description,
      billable: input.billable,
      rateCents: await defaultRateCents(tx, matter)
    }).returning()
    entryId = row!.id
  }

  await tx.update(captureItems).set({ status: 'accepted', timeEntryId: entryId, updatedAt: new Date() }).where(inArray(captureItems.id, input.itemIds))

  // Learn from a correction: next time these people's mail goes straight to this matter.
  const corrected = items.filter(i => i.matterId !== input.matterId)
  const learned = [...new Set(corrected.flatMap(i => i.people.map(p => p.email)))]
  for (const email of learned) {
    await tx.insert(captureRules).values({ email, matterId: input.matterId })
      .onConflictDoUpdate({ target: captureRules.email, set: { matterId: input.matterId, updatedAt: new Date() } })
  }
  const [after] = await tx.select().from(timeEntries).where(eq(timeEntries.id, entryId))
  return { entry: after!, before, learned }
}
