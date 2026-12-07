import { z } from 'zod'
import { INTAKE_SOURCES } from './intake'

/**
 * Where a prospect's details can come from besides typing them in: an email,
 * a Google Form response, pasted text, and later the consult's meeting notes.
 * Claude reads the text and fills in the fields; nothing is saved until the
 * user checks the form and presses Add or Apply.
 */

// No length limits here: Claude's structured output does not take them. Values are clipped after.
const opt = (_max: number) => z.string().nullable()

/** What Claude reads out of an email, form response or pasted text. Every field may be null. */
export const IntakeExtract = z.object({
  isInquiry: z.boolean(),
  type: z.enum(['person', 'company']),
  firstName: opt(200),
  lastName: opt(200),
  companyName: opt(300),
  email: opt(300),
  phone: opt(100),
  jobTitle: opt(200),
  title: opt(300),
  source: z.enum(INTAKE_SOURCES).nullable(),
  referredBy: opt(200),
  description: opt(5000),
  marks: opt(2000),
  goodsServices: opt(5000),
  deadline: opt(300),
  otherParties: z.array(z.object({ name: z.string(), role: z.string() }))
})
export type IntakeExtract = z.infer<typeof IntakeExtract>

/** The fields the meeting-notes reader may suggest changing. */
export const SUGGEST_FIELDS = {
  title: 'What they need',
  description: 'Notes on what they want',
  marks: 'Marks',
  goodsServices: 'Goods and services',
  deadline: 'Deadline',
  referredBy: 'Referred by',
  billingMode: 'Billing',
  hourlyRate: 'Hourly rate',
  flatFee: 'Flat fee'
} as const
export type SuggestField = keyof typeof SUGGEST_FIELDS

/** What Claude proposes after reading consult notes. Each item is accepted or skipped by the user. */
export const IntakeSuggestions = z.object({
  summary: z.string(),
  changes: z.array(z.object({
    field: z.enum(Object.keys(SUGGEST_FIELDS) as [SuggestField, ...SuggestField[]]),
    value: z.string(),
    why: z.string()
  })),
  newParties: z.array(z.object({ name: z.string(), role: z.string(), why: z.string() })),
  followUps: z.array(z.string())
})
export type IntakeSuggestions = z.infer<typeof IntakeSuggestions>

/** What the New prospect form is filled with. */
export interface IntakePrefill {
  contactId: string | null
  contactName: string | null
  type: 'person' | 'company'
  firstName: string
  lastName: string
  companyName: string
  email: string
  phone: string
  person: { firstName: string, lastName: string, email: string, phone: string, jobTitle: string }
  title: string
  source: string | undefined
  referredBy: string
  description: string
  marks: string
  goodsServices: string
  deadline: string
  otherParties: { name: string, role: string }[]
}

/** Turns what Claude read into the New prospect form, with an existing contact if the email is already known. */
export function toPrefill(x: IntakeExtract, match: { id: string, displayName: string } | null, fallbackSource: string | null): IntakePrefill {
  const s = (v: string | null | undefined, max = 200) => (v ?? '').trim().slice(0, max)
  const company = x.type === 'company'
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s(x.email, 300)) ? s(x.email, 300) : ''
  return {
    contactId: match?.id ?? null,
    contactName: match?.displayName ?? null,
    type: x.type,
    firstName: company ? '' : s(x.firstName),
    lastName: company ? '' : s(x.lastName),
    companyName: company ? s(x.companyName, 300) : '',
    email: company ? '' : email,
    phone: company ? '' : s(x.phone, 100),
    person: company
      ? { firstName: s(x.firstName), lastName: s(x.lastName), email, phone: s(x.phone, 100), jobTitle: s(x.jobTitle) }
      : { firstName: '', lastName: '', email: '', phone: '', jobTitle: '' },
    title: s(x.title, 300),
    source: x.source ?? fallbackSource ?? undefined,
    referredBy: s(x.referredBy),
    description: s(x.description, 20000),
    marks: s(x.marks, 2000),
    goodsServices: s(x.goodsServices, 5000),
    deadline: s(x.deadline, 300),
    otherParties: x.otherParties.filter(p => p.name.trim()).slice(0, 30).map(p => ({ name: s(p.name), role: s(p.role, 80) || 'Other' }))
  }
}

/** The Google Form's id from its edit link, its share link, or the bare id. */
export function formIdFromLink(link: string): string | null {
  const t = link.trim()
  const m = t.match(/\/forms\/d\/(?:e\/)?([A-Za-z0-9_-]{20,})/)
  if (m) return m[1]!
  return /^[A-Za-z0-9_-]{20,}$/.test(t) ? t : null
}

export const IntakeFormInput = z.object({ link: z.string().trim().max(500).nullable() })

/** Text to read: exactly one of an email, a form response, or pasted text. */
export const IntakeExtractInput = z.object({
  gmailMessageId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/).optional(),
  formResponseId: z.string().regex(/^[A-Za-z0-9_-]{6,200}$/).optional(),
  text: z.string().trim().min(20, 'Paste a little more text').max(60000).optional()
}).refine(v => [v.gmailMessageId, v.formResponseId, v.text].filter(Boolean).length === 1, 'Choose one email, form response or text')

export const IntakeSuggestInput = z.object({
  meetingNoteId: z.string().regex(/^[0-9a-f-]{32,36}$/i).optional(),
  text: z.string().trim().min(20, 'Paste a little more of the notes').max(100000).optional()
}).refine(v => !!v.meetingNoteId !== !!v.text, 'Choose a meeting note or paste the notes')

/** Plain text from HTML mail: tags dropped, entities decoded, blank lines squeezed. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, '\'')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Leaves out quoted earlier messages ("On Tue, ... wrote:") so Claude reads the new part first, keeping the rest after a marker. */
export function trimQuoted(text: string, max = 20000): string {
  const cut = text.search(/\n(On .{5,200} wrote:|-{2,} ?Original Message ?-{2,}|From: .+\nSent: )/)
  const fresh = cut > 0 ? text.slice(0, cut).trim() : text
  const rest = cut > 0 ? text.slice(cut).trim() : ''
  const out = rest ? `${fresh}\n\n[Earlier messages in the thread]\n${rest}` : fresh
  return out.slice(0, max)
}

/** The intake form as the Intake page sees it. */
export interface IntakeFormState {
  form: { id: string, title: string, url: string } | null
  canRead: boolean
  responses: { id: string, submittedAt: string, email: string | null, name: string | null, answers: { question: string, answer: string }[] }[]
  error: string | null
}
