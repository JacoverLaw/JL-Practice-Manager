import { z } from 'zod'
import { BILLING_INCREMENT_MINUTES } from './time'

/**
 * Drafting time entries from sent email and calendar events. The pure parts
 * live here so they can be tested without Google or a database: reading
 * addresses, cleaning subjects, estimating time and writing the description.
 */

export const FIRM_TIME_ZONE = 'America/Chicago'

/** Free mail providers: sharing one of these says nothing about who someone works for. */
export const GENERIC_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'hotmail.com', 'outlook.com', 'live.com', 'msn.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'comcast.net', 'att.net', 'sbcglobal.net', 'verizon.net',
  'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'zoho.com', 'yahoo.co.uk', 'hotmail.co.uk'
])

export interface Person { email: string, name: string | null }

/** Parses a To or Cc header ("Jane Doe <jane@x.com>, bob@y.com") into people, lower-casing the addresses. */
export function parseAddressList(header: string | null | undefined): Person[] {
  if (!header) return []
  const out: Person[] = []
  // Split on commas that are not inside quotes or angle brackets.
  const parts: string[] = []
  let cur = ''
  let quoted = false
  let angle = false
  for (const ch of header) {
    if (ch === '"') quoted = !quoted
    else if (ch === '<') angle = true
    else if (ch === '>') angle = false
    if (ch === ',' && !quoted && !angle) {
      parts.push(cur)
      cur = ''
    }
    else {
      cur += ch
    }
  }
  parts.push(cur)
  for (const raw of parts) {
    const part = raw.trim()
    if (!part) continue
    const m = part.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/)
    const email = (m ? m[2]! : part).trim().toLowerCase().replace(/^mailto:/, '')
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) continue
    const name = m ? m[1]!.trim().replace(/^"(.*)"$/, '$1').trim() || null : null
    if (!out.some(p => p.email === email)) out.push({ email, name })
  }
  return out
}

export function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase()
}

/** Strips reply and forward prefixes: "RE: Fwd: WAVELENGTH" → "WAVELENGTH". */
export function cleanSubject(subject: string | null | undefined): string {
  let s = String(subject ?? '').replace(/\s+/g, ' ').trim()
  for (;;) {
    const next = s.replace(/^(re|fw|fwd|aw|wg|tr)\s*(\[\d+\])?\s*:\s*/i, '').trim()
    if (next === s) break
    s = next
  }
  return s
}

/** The calendar day an instant falls on at the firm, as YYYY-MM-DD. */
export function firmDay(at: Date): string {
  return at.toLocaleDateString('en-CA', { timeZone: FIRM_TIME_ZONE })
}

/** The instant a firm calendar day starts, e.g. midnight Chicago time. */
export function startOfFirmDay(day: string): Date {
  // Try both offsets Chicago uses and keep the one that lands on midnight there.
  for (const offset of ['-06:00', '-05:00']) {
    const d = new Date(`${day}T00:00:00${offset}`)
    if (d.toLocaleTimeString('en-GB', { timeZone: FIRM_TIME_ZONE, hour12: false }).startsWith('00:00') && firmDay(d) === day) return d
  }
  return new Date(`${day}T06:00:00Z`)
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** What was read from Gmail or Calendar, before it is matched to a matter. */
export interface CapturedSource {
  source: 'gmail' | 'calendar'
  externalId: string
  occurredAt: Date
  subject: string
  snippet: string
  /** People outside the firm the email went to, or who were invited. */
  people: Person[]
  /** Calendar only: how long the event ran. */
  durationMinutes: number | null
  /** Calendar only: whether it had a video or phone link. */
  isCall?: boolean
}

/** One item as the review screen and the drafting below see it. */
export interface CaptureItemView {
  id: string
  source: 'gmail' | 'calendar'
  occurredAt: string
  workedOn: string
  subject: string
  snippet: string
  people: Person[]
  durationMinutes: number | null
  isCall: boolean
  matterId: string | null
  /** Who the item was with, as the description should say it: "client" or a name. */
  who: string
  reason: string | null
  /** Other matters that also fit, best first. */
  alternatives: string[]
}

/** Rounds up to the next tenth of an hour. */
export function roundUp(minutes: number) {
  return Math.max(BILLING_INCREMENT_MINUTES, Math.ceil(minutes / BILLING_INCREMENT_MINUTES - 1e-9) * BILLING_INCREMENT_MINUTES)
}

/**
 * A first guess at the time: 0.2 for the first email of the day on a matter and
 * 0.1 for each one after (capped at an hour of email), plus each meeting's length.
 * Sent email shows less than the work behind it, so this is a floor to edit.
 */
export function estimateMinutes(items: Pick<CaptureItemView, 'source' | 'durationMinutes'>[]): number {
  const emails = items.filter(i => i.source === 'gmail').length
  const meetings = items.filter(i => i.source === 'calendar').reduce((sum, i) => sum + roundUp(i.durationMinutes ?? 0), 0)
  const emailMinutes = emails ? Math.min(60, 12 + (emails - 1) * 6) : 0
  return Math.min(1440, Math.max(12, emailMinutes + meetings))
}

const joinSubjects = (subjects: string[]) => [...new Set(subjects.filter(Boolean))].join('; ')

/**
 * The description in the firm's own style: past-tense phrases without a
 * subject, tasks separated by semicolons, e.g.
 * "Emails with client re: WAVELENGTH takedown; call with client re: renewal strategy".
 */
export function draftDescription(items: Pick<CaptureItemView, 'source' | 'subject' | 'who' | 'isCall' | 'occurredAt'>[]): string {
  const sorted = [...items].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))
  const parts: string[] = []
  const emailsByWho = new Map<string, string[]>()
  for (const i of sorted.filter(i => i.source === 'gmail')) {
    const list = emailsByWho.get(i.who) ?? []
    list.push(cleanSubject(i.subject))
    emailsByWho.set(i.who, list)
  }
  for (const [who, subjects] of emailsByWho) {
    const about = joinSubjects(subjects)
    const lead = subjects.length === 1 ? `Email to ${who}` : `Emails with ${who}`
    parts.push(about ? `${lead} re: ${about}` : lead)
  }
  for (const i of sorted.filter(i => i.source === 'calendar')) {
    // "Call re: X" or "Zoom - X" would otherwise read "Call with client re: Call re: X".
    const title = cleanSubject(i.subject).replace(/^(?:phone\s+|zoom\s+|teams\s+|video\s+)?(?:call|meeting|mtg|zoom|conference)(?:\s+with\s+[^:\-–]+?)?\s*(?:re:|re\s|[-–:])\s*/i, '')
    parts.push(`${i.isCall ? 'Call' : 'Meeting'} with ${i.who}${title ? ` re: ${title}` : ''}`)
  }
  // One sentence: only the first phrase starts with a capital.
  const text = parts.map((p, i) => i ? p.charAt(0).toLowerCase() + p.slice(1) : p).join('; ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export interface DraftEntry {
  /** Stable for one day and matter (or, unmatched, one day and outside domain). */
  key: string
  workedOn: string
  matterId: string | null
  itemIds: string[]
  minutes: number
  description: string
  reason: string | null
  alternatives: string[]
}

/**
 * One draft entry per matter per day, the way time is usually written up.
 * Items that matched no matter are grouped by day and by whom they were with,
 * so choosing a matter once covers the whole conversation.
 */
export function groupDrafts(items: CaptureItemView[]): DraftEntry[] {
  const groups = new Map<string, CaptureItemView[]>()
  for (const i of items) {
    const key = i.matterId
      ? `${i.workedOn}|${i.matterId}`
      : `${i.workedOn}|?${i.people[0] ? domainKey(i.people[0].email) : i.subject}`
    const list = groups.get(key) ?? []
    list.push(i)
    groups.set(key, list)
  }
  return [...groups].map(([key, list]) => {
    const reasons = [...new Set(list.map(i => i.reason).filter((r): r is string => !!r))]
    const alternatives = [...new Set(list.flatMap(i => i.alternatives))].filter(id => id !== list[0]!.matterId)
    return {
      key,
      workedOn: list[0]!.workedOn,
      matterId: list[0]!.matterId,
      itemIds: list.map(i => i.id),
      minutes: estimateMinutes(list),
      description: draftDescription(list),
      reason: reasons.slice(0, 2).join(' · ') || null,
      alternatives: alternatives.slice(0, 5)
    }
  }).sort((a, b) => a.workedOn === b.workedOn
    ? (a.matterId ? 0 : 1) - (b.matterId ? 0 : 1) || a.key.localeCompare(b.key)
    : a.workedOn < b.workedOn ? 1 : -1)
}

function domainKey(email: string) {
  const d = domainOf(email)
  return GENERIC_DOMAINS.has(d) ? email : d
}

// ── Inputs ─────────────────────────────────────────────────────────────────

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01')

export const GoogleKeysInput = z.object({
  clientId: z.string().trim().min(20, 'Paste the client ID from Google Cloud').max(300)
    .refine(v => v.endsWith('.apps.googleusercontent.com'), 'A Google client ID ends in .apps.googleusercontent.com'),
  clientSecret: z.string().trim().min(10, 'Paste the client secret from Google Cloud').max(300)
})

export const CaptureOptions = z.object({
  gmail: z.boolean().default(true),
  calendar: z.boolean().default(true),
  /** Addresses or @domains never to draft time from, e.g. "@altlegal.com". */
  skip: z.array(z.string().trim().toLowerCase().max(200)).max(500).default([])
})
export type CaptureOptions = z.infer<typeof CaptureOptions>

/** The longest stretch read in one go, to keep a click quick. */
export const MAX_CAPTURE_DAYS = 14

export const CaptureRunInput = z.object({ from: isoDate, to: isoDate })
  .refine(r => r.from <= r.to, 'The start date must come first')
  .refine(r => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 < MAX_CAPTURE_DAYS, `Choose ${MAX_CAPTURE_DAYS} days or fewer`)

export const CaptureAcceptInput = z.object({
  itemIds: z.array(z.string().uuid()).min(1).max(200),
  matterId: z.string().uuid('Choose a matter'),
  workedOn: isoDate,
  minutes: z.number().int().min(1, 'Enter how long').max(1440),
  description: z.string().trim().max(5000),
  billable: z.boolean().default(true),
  /** Add the description to this entry (a timer logged that day) instead of making a new one. Its hours stay. */
  intoEntryId: z.string().uuid().nullish()
})
export type CaptureAcceptInput = z.infer<typeof CaptureAcceptInput>

export const CaptureDismissInput = z.object({
  itemIds: z.array(z.string().uuid()).min(1).max(500),
  /** Also skip this address or @domain from now on. */
  skip: z.string().trim().toLowerCase().max(200).nullish()
})
