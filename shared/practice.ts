import { z } from 'zod'

/** Roles a contact can hold on a matter, besides being its client. */
export const MATTER_ROLES = [
  'Client contact',
  'Billing contact',
  'Opposing party',
  'Opposing counsel',
  'Co-counsel',
  'Examiner',
  'Related party',
  'Other'
] as const

export const PRACTICE_AREAS = [
  'Trademark prosecution',
  'Trademark enforcement',
  'TTAB proceedings',
  'Copyright',
  'Licensing and agreements',
  'Privacy and social media',
  'General IP counseling',
  'Other'
] as const

export const TAG_COLORS = ['neutral', 'primary', 'info', 'success', 'warning', 'error'] as const

const optionalText = z.string().trim().max(2000).optional().nullable().transform(v => v || null)

export const ContactInput = z.object({
  type: z.enum(['person', 'company']),
  firstName: optionalText,
  lastName: optionalText,
  companyName: optionalText,
  companyId: z.string().uuid().optional().nullable().transform(v => v || null),
  jobTitle: optionalText,
  email: z.union([z.string().trim().email(), z.literal('')]).optional().nullable().transform(v => v || null),
  phone: optionalText,
  address: optionalText,
  notes: z.string().trim().max(20000).optional().nullable().transform(v => v || null)
}).superRefine((c, ctx) => {
  if (c.type === 'person' && !c.firstName && !c.lastName) {
    ctx.addIssue({ code: 'custom', path: ['lastName'], message: 'Enter a first or last name' })
  }
  if (c.type === 'company' && !c.companyName) {
    ctx.addIssue({ code: 'custom', path: ['companyName'], message: 'Enter the company name' })
  }
})
export type ContactInput = z.infer<typeof ContactInput>

export function contactDisplayName(c: { type: 'person' | 'company', firstName?: string | null, lastName?: string | null, companyName?: string | null }): string {
  return c.type === 'company'
    ? (c.companyName ?? '').trim()
    : [c.firstName, c.lastName].filter(Boolean).join(' ').trim()
}

const cents = z.number().int().min(0).max(100_000_000).optional().nullable().transform(v => v ?? null)
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01')

const MatterFields = {
  title: z.string().trim().min(1, 'Enter a title').max(300),
  clientId: z.string().uuid('Choose a client'),
  statusId: z.string().uuid(),
  practiceArea: optionalText,
  description: z.string().trim().max(20000).optional().nullable().transform(v => v || null),
  billingMode: z.enum(['hourly', 'flat_fee', 'mixed']),
  hourlyRateCents: cents,
  flatFeeCents: cents,
  openedOn: isoDate,
  tagIds: z.array(z.string().uuid()).max(50),
  parties: z.array(z.object({
    contactId: z.string().uuid(),
    // Free text so roles copied from Clio survive an edit; the forms offer MATTER_ROLES.
    role: z.string().trim().min(1).max(80)
  })).max(100)
}

export const MatterTemplateInput = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(120),
  titleHint: optionalText,
  practiceArea: optionalText,
  description: z.string().trim().max(20000).optional().nullable().transform(v => v || null),
  billingMode: z.enum(['hourly', 'flat_fee', 'mixed']),
  hourlyRateCents: cents,
  flatFeeCents: cents,
  tagIds: z.array(z.string().uuid()).max(50).default([])
})
export type MatterTemplateInput = z.infer<typeof MatterTemplateInput>

export const MatterCreateInput = z.object({
  ...MatterFields,
  templateId: z.string().uuid().optional().nullable().transform(v => v || null),
  tagIds: MatterFields.tagIds.default([]),
  parties: MatterFields.parties.default([]),
  /** The conflict search the user ran and reviewed before opening the matter. */
  conflict: z.object({
    terms: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
    notes: z.string().trim().max(5000).optional().nullable().transform(v => v || null)
  })
})
export type MatterCreateInput = z.infer<typeof MatterCreateInput>

/**
 * Every field is optional and a field left out is left alone. In particular
 * tags and parties carry no default here: defaulting them to an empty list
 * would wipe them on every unrelated edit.
 */
export const MatterUpdateInput = z.object({
  ...MatterFields,
  closedOn: isoDate.optional().nullable().transform(v => v || null)
}).partial()
export type MatterUpdateInput = z.infer<typeof MatterUpdateInput>

export function formatCents(cents: number | null | undefined): string {
  if (cents == null) return ''
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

/** Parses "1,850", "$1850.50" and similar into whole cents; null when blank or invalid. */
export function parseDollars(input: string | number | null | undefined): number | null {
  if (input == null || input === '') return null
  const n = Number(String(input).replace(/[$,\s]/g, ''))
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100)
}
