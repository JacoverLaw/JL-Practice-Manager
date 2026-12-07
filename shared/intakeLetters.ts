import { z } from 'zod'
import { formatCents } from './practice'

/**
 * Engagement letters made from Google Docs templates. A template is any Google
 * Doc with fields in double braces, such as {{Client}}; making a letter copies
 * the template into the prospect's folder in Drive and fills the fields in.
 * Aric sends it for signature with Google eSignature himself (it has no API),
 * and the app spots the signed PDF that eSignature saves beside the letter.
 */

export const LETTER_FIELDS = {
  'Date': 'Today, e.g. December 7, 2026',
  'Client': 'The client\'s full legal name',
  'Client reference': 'How the letter refers to the client, e.g. Client or Ms. Wormley',
  'Contact': 'The person the letter is addressed to',
  'Contact title': 'Their job title',
  'Email': 'Their email address',
  'Address': 'The client\'s mailing address',
  'Salutation': 'After "Dear", e.g. Mr. Levine or Kimberley',
  'Scope': 'What the firm will do, e.g. the clearance and registration of the EMBER & OAK trademark',
  'Matter': 'The matter title',
  'Marks': 'The marks, one per line',
  'Goods and services': 'Goods and services',
  'Hourly rate': 'e.g. $400',
  'Flat fee': 'e.g. $1,950',
  'Retainer': 'e.g. $2,500',
  'Retainer link': 'The Confido page where the client pays the retainer'
} as const
export type LetterField = keyof typeof LETTER_FIELDS
export const LETTER_FIELD_NAMES = Object.keys(LETTER_FIELDS) as LetterField[]

export interface LetterTemplate { id: string, name: string }
export const LetterSettings = z.object({
  /** "Prospects" in My Drive: one folder per prospect, made the first time a letter is. */
  prospectsFolderId: z.string().max(200).nullable().default(null),
  /** Where templates made from past letters are put. */
  templatesFolderId: z.string().max(200).nullable().default(null),
  templates: z.array(z.object({ id: z.string().max(200), name: z.string().max(300) })).max(30).default([])
})
export type LetterSettings = z.infer<typeof LetterSettings>

/** A Google Doc, Word file or PDF id from any of its links, or the bare id. */
export function driveIdFromLink(link: string): string | null {
  const t = link.trim()
  const m = t.match(/\/(?:document|file|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]{20,})/) ?? t.match(/[?&]id=([A-Za-z0-9_-]{20,})/)
  if (m) return m[1]!
  return /^[A-Za-z0-9_-]{20,}$/.test(t) ? t : null
}

export const TemplateAddInput = z.object({
  link: z.string().trim().min(10, 'Paste the link').max(500),
  /** True: a past letter (Word, PDF or Doc) to turn into a template; false: a Google Doc that already has {{fields}}. */
  fromPastLetter: z.boolean().default(false),
  name: z.string().trim().max(300).optional()
})

export const LetterMakeInput = z.object({
  templateId: z.string().regex(/^[A-Za-z0-9_-]{20,}$/),
  values: z.record(z.string(), z.string().max(5000))
})

export const RetainerInput = z.object({ amountCents: z.number().int().min(100).max(100_000_000) })

/** The first name, for "Dear Kimberley"; a company letter is to its contact person. */
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? ''

/** The fields filled in from the prospect, for the user to check before the letter is made. */
export function letterValues(i: {
  title: string
  marks: string | null
  goodsServices: string | null
  hourlyRateCents: number | null
  flatFeeCents: number | null
  retainerCents: number | null
  retainerLinkUrl: string | null
}, client: { type: 'person' | 'company', displayName: string, firstName: string | null, lastName: string | null, email: string | null, address: string | null },
person: { displayName: string, firstName: string | null, email: string | null, jobTitle: string | null } | null,
today: Date = new Date()): Record<LetterField, string> {
  const company = client.type === 'company'
  const contact = company ? person : { displayName: client.displayName, firstName: client.firstName, email: client.email, jobTitle: null }
  const fullName = company ? client.displayName : [client.firstName, client.lastName].filter(Boolean).join(' ') || client.displayName
  return {
    'Date': today.toLocaleDateString('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: 'long', day: 'numeric' }),
    'Client': fullName,
    'Client reference': 'Client',
    'Contact': contact?.displayName ?? '',
    'Contact title': contact?.jobTitle ?? '',
    'Email': (contact?.email || client.email || '').split(/[,;\s]+/)[0] ?? '',
    'Address': (client.address ?? '').trim(),
    'Salutation': contact ? (contact.firstName || firstName(contact.displayName)) : '',
    // "Trademark search" reads "matters relating to trademark search"; "EMBER & OAK ..." keeps its capitals.
    'Scope': `matters relating to ${/^[A-Z][a-z]/.test(i.title) ? i.title[0]!.toLowerCase() + i.title.slice(1) : i.title}`,
    'Matter': i.title,
    'Marks': (i.marks ?? '').trim(),
    'Goods and services': (i.goodsServices ?? '').trim(),
    'Hourly rate': i.hourlyRateCents == null ? '' : formatCents(i.hourlyRateCents).replace(/\.00$/, ''),
    'Flat fee': i.flatFeeCents == null ? '' : formatCents(i.flatFeeCents).replace(/\.00$/, ''),
    'Retainer': i.retainerCents == null ? '' : formatCents(i.retainerCents).replace(/\.00$/, ''),
    'Retainer link': i.retainerLinkUrl ?? ''
  }
}

/** The fields a template uses, in the order they first appear. */
export function fieldsIn(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/\{\{\s*([^{}]{1,60}?)\s*\}\}/g)) {
    if (!out.includes(m[1]!)) out.push(m[1]!)
  }
  return out
}

/** "Lumen Skin Labs LLC - Engagement Letter - 2026-12-07" */
export const letterName = (client: string, today: Date = new Date()) =>
  `${client.replace(/[\\/:*?"<>|]/g, ' ').trim()} - Engagement Letter - ${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(today)}`

/**
 * Which PDF in the prospect's folder is the signed letter: a PDF made after the
 * letter, preferring one whose name says signed or carries the letter's name.
 */
export function pickSigned(files: { id: string, name: string, createdTime: string, mimeType: string }[], letter: { name: string | null, madeAt: Date | string | null }) {
  const after = letter.madeAt ? new Date(letter.madeAt).getTime() : 0
  const pdfs = files.filter(f => f.mimeType === 'application/pdf' && new Date(f.createdTime).getTime() > after)
  const score = (f: { name: string }) => (/sign/i.test(f.name) ? 2 : 0) + (letter.name && f.name.toLowerCase().includes(letter.name.toLowerCase().slice(0, 30)) ? 1 : 0)
  return pdfs.sort((a, b) => score(b) - score(a) || b.createdTime.localeCompare(a.createdTime))[0] ?? null
}

/** What Claude marks in a past letter: text to swap for a field, or to delete (field null). */
export const TemplateMarks = z.object({
  replacements: z.array(z.object({ find: z.string(), field: z.enum(LETTER_FIELD_NAMES as [LetterField, ...LetterField[]]).nullable() }))
})
export type TemplateMarks = z.infer<typeof TemplateMarks>
