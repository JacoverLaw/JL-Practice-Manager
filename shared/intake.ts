import { z } from 'zod'

/** Open stages, in board order. Each is a column on the Intake page. */
export const INTAKE_OPEN_STAGES = ['inquiry', 'consult', 'engagement', 'ready'] as const
export const INTAKE_CLOSED_STAGES = ['converted', 'not_hired', 'declined'] as const
export type IntakeStage = typeof INTAKE_OPEN_STAGES[number] | typeof INTAKE_CLOSED_STAGES[number]

export const INTAKE_STAGES: Record<IntakeStage, { label: string, hint: string }> = {
  inquiry: { label: 'New inquiry', hint: 'Get the facts, book a consult' },
  consult: { label: 'Consult', hint: 'Talk, check conflicts, quote' },
  engagement: { label: 'Engagement', hint: 'Letter out for signature' },
  ready: { label: 'Ready to open', hint: 'Signed; open client and matter' },
  converted: { label: 'Became a client', hint: '' },
  not_hired: { label: 'Not hired', hint: '' },
  declined: { label: 'Declined by you', hint: '' }
}

export const isOpenStage = (s: string): s is typeof INTAKE_OPEN_STAGES[number] => (INTAKE_OPEN_STAGES as readonly string[]).includes(s)

export const INTAKE_SOURCES = ['Referral', 'Website', 'Past client', 'Email', 'Phone', 'Other'] as const

/** Roles offered for the other people named in an intake. */
export const INTAKE_PARTY_ROLES = ['Opposing party', 'Owner of a conflicting mark', 'Co-owner', 'Related company', 'Other'] as const

/**
 * Where a contact stands with the firm. Worked out from their matters and
 * intakes rather than stored, so it can never fall out of step.
 */
export const CLIENT_STATUSES = {
  client: { label: 'Client', color: 'success' },
  former: { label: 'Former client', color: 'neutral' },
  prospect: { label: 'Prospective client', color: 'warning' },
  not_hired: { label: 'Prospect, not hired', color: 'neutral' }
} as const
export type ClientStatus = keyof typeof CLIENT_STATUSES

const text = (max = 2000) => z.string().trim().max(max).optional().nullable().transform(v => v || null)
const email = z.union([z.string().trim().email(), z.literal('')]).optional().nullable().transform(v => v || null)
const cents = z.number().int().min(0).max(100_000_000).optional().nullable().transform(v => v ?? null)

export const IntakeParty = z.object({
  name: z.string().trim().min(1).max(200),
  role: z.string().trim().min(1).max(80)
})

/** The details of an intake that the prospect page edits. */
const IntakeFields = {
  title: z.string().trim().min(1, 'Say in a few words what they need').max(300),
  source: text(80),
  referredBy: text(200),
  description: text(20000),
  marks: text(2000),
  goodsServices: text(5000),
  deadline: text(300),
  otherParties: z.array(IntakeParty).max(50),
  consultAt: z.string().datetime({ offset: true }).optional().nullable().transform(v => v || null),
  consultNotes: text(50000),
  templateId: z.string().uuid().optional().nullable().transform(v => v || null),
  billingMode: z.enum(['hourly', 'flat_fee', 'mixed']).optional().nullable().transform(v => v || null),
  hourlyRateCents: cents,
  flatFeeCents: cents
}

/**
 * A new prospect: either someone already in the contacts (a former client, or a
 * company already on file), or a new person or company typed in.
 */
export const IntakeCreateInput = z.object({
  contactId: z.string().uuid().optional().nullable().transform(v => v || null),
  type: z.enum(['person', 'company']).default('person'),
  firstName: text(200),
  lastName: text(200),
  companyName: text(300),
  email,
  phone: text(100),
  /** For a company: the person the firm deals with. */
  person: z.object({ firstName: text(200), lastName: text(200), email, phone: text(100), jobTitle: text(200) }).optional().nullable(),
  title: IntakeFields.title,
  source: IntakeFields.source,
  referredBy: IntakeFields.referredBy,
  description: IntakeFields.description,
  marks: IntakeFields.marks,
  goodsServices: IntakeFields.goodsServices,
  deadline: IntakeFields.deadline,
  otherParties: IntakeFields.otherParties.default([]),
  /** Where the details came from, when they were read from an email or the intake form. */
  gmailMessageId: text(100),
  formResponseId: text(200)
}).superRefine((c, ctx) => {
  if (c.contactId) return
  if (c.type === 'person' && !c.firstName && !c.lastName) ctx.addIssue({ code: 'custom', path: ['lastName'], message: 'Enter their name' })
  if (c.type === 'company' && !c.companyName) ctx.addIssue({ code: 'custom', path: ['companyName'], message: 'Enter the company name' })
})
export type IntakeCreateInput = z.infer<typeof IntakeCreateInput>

/** A field left out is left alone. */
export const IntakeUpdateInput = z.object({
  ...IntakeFields,
  stage: z.enum(INTAKE_OPEN_STAGES),
  personId: z.string().uuid().optional().nullable().transform(v => v || null),
  letterSent: z.boolean(),
  letterSigned: z.boolean(),
  /** The Calendar event the consult was found on, and the meeting note read from it. */
  consultEventId: text(1024),
  meetingNoteId: text(100)
}).partial()
export type IntakeUpdateInput = z.infer<typeof IntakeUpdateInput>

export const IntakeCloseInput = z.object({
  outcome: z.enum(['not_hired', 'declined']),
  reason: text(2000)
})

export const IntakeClearInput = z.object({ notes: text(5000) })

export const IntakeConflictInput = z.object({
  /** Names to search besides the ones on the intake, such as a former company name. */
  extraTerms: z.array(z.string().trim().min(1).max(200)).max(30).default([])
})

/** Opening the client and matter. */
export const IntakeConvertInput = z.object({
  title: z.string().trim().min(1, 'Enter a title').max(300),
  statusId: z.string().uuid(),
  practiceArea: text(200),
  description: text(20000),
  clientReference: text(200),
  billingMode: z.enum(['hourly', 'flat_fee', 'mixed']),
  hourlyRateCents: cents,
  flatFeeCents: cents,
  openedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  templateId: z.string().uuid().optional().nullable().transform(v => v || null),
  tagIds: z.array(z.string().uuid()).max(50).default([]),
  /** The intake's other parties to add to the matter. Each becomes a contact unless one is picked. */
  parties: z.array(z.object({
    name: z.string().trim().min(1).max(300),
    type: z.enum(['person', 'company']),
    role: z.string().trim().min(1).max(80),
    contactId: z.string().uuid().optional().nullable().transform(v => v || null)
  })).max(50).default([])
})
export type IntakeConvertInput = z.infer<typeof IntakeConvertInput>

/** Splits "EMBER & OAK, EMBER (logo)" or one mark per line into separate names. */
export function splitMarks(marks: string | null | undefined): string[] {
  return (marks ?? '').split(/[\n;,]+/).map(m => m.replace(/\((word|logo|design|stylized|word mark)\)/gi, '').trim()).filter(m => m.length > 1)
}

/** Every name a prospect's conflict check searches for, without repeats. */
export function intakeConflictTerms(i: { contactName: string, personName?: string | null, otherParties: { name: string }[], marks?: string | null }, extra: string[] = []): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of [i.contactName, i.personName, ...i.otherParties.map(p => p.name), ...splitMarks(i.marks), ...extra]) {
    const t = (raw ?? '').trim()
    if (!t || seen.has(t.toLowerCase())) continue
    seen.add(t.toLowerCase())
    out.push(t)
  }
  return out
}

/** True when a change touches anything the conflict check searched, so the check must be run again. */
export function touchesConflict(update: IntakeUpdateInput): boolean {
  return update.otherParties !== undefined || update.marks !== undefined || update.personId !== undefined
}

export interface IntakeProgress {
  stage: IntakeStage
  consultAt: string | Date | null
  conflictClearedAt: string | Date | null
  hasConflictCheck: boolean
  letterSentAt: string | Date | null
  letterSignedAt: string | Date | null
}

/** The steps across the top of a prospect's page, each done, current or still to come. */
export function intakeSteps(i: IntakeProgress) {
  const converted = i.stage === 'converted'
  // The conflict check comes before the consult, so nothing confidential is heard first.
  const done = [
    true,
    !!i.conflictClearedAt || converted,
    !!i.consultAt || converted,
    !!i.letterSignedAt || converted,
    converted
  ]
  const current = done.indexOf(false)
  const names = ['Intake', 'Conflict check', 'Consult', 'Engagement letter', 'Client']
  return names.map((name, n) => ({ name, state: done[n] ? 'done' as const : n === current ? 'now' as const : 'todo' as const }))
}

/** The one thing to do next, shown on the prospect's card on the board. */
export function nextStep(i: IntakeProgress): string {
  if (!isOpenStage(i.stage)) return INTAKE_STAGES[i.stage].label
  if (!i.hasConflictCheck) return 'Run conflict check'
  if (!i.conflictClearedAt) return 'Review conflict check'
  if (!i.consultAt && i.stage === 'inquiry') return 'Book consult'
  if (!i.letterSentAt) return 'Send engagement letter'
  if (!i.letterSignedAt) return 'Waiting for signature'
  return 'Open as client'
}
