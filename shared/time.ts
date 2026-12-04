import { z } from 'zod'

/** Time is billed in tenths of an hour. */
export const BILLING_INCREMENT_MINUTES = 6

export const EXPENSE_CATEGORIES = [
  'USPTO filing fee',
  'Foreign associate fee',
  'Court or TTAB fee',
  'Search report',
  'Courier and postage',
  'Copies and printing',
  'Travel',
  'Other'
] as const

/** Rounds stopwatch time up to the next billing increment; anything started bills at least one. */
export function billableMinutes(seconds: number, increment = BILLING_INCREMENT_MINUTES): number {
  const minutes = Math.max(0, seconds) / 60
  return Math.max(increment, Math.ceil(minutes / increment - 1e-9) * increment)
}

/**
 * Reads a typed duration into whole minutes. Accepts decimal hours ("1.5"),
 * clock style ("1:30"), and units ("90m", "1h 30m", "2h"). Null when it is
 * not a duration or not between one minute and 24 hours.
 */
export function parseDuration(input: string | number | null | undefined): number | null {
  if (input == null) return null
  const s = String(input).trim().toLowerCase()
  if (!s) return null
  let minutes: number
  let m: RegExpMatchArray | null
  if ((m = s.match(/^(\d{1,2}):([0-5]\d)$/))) {
    minutes = Number(m[1]) * 60 + Number(m[2])
  }
  else if ((m = s.match(/^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?$/)) && (m[1] || m[2])) {
    minutes = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)
  }
  else if (/^\d*\.?\d+$/.test(s)) {
    minutes = Number(s) * 60
  }
  else {
    return null
  }
  minutes = Math.round(minutes)
  return minutes >= 1 && minutes <= 1440 ? minutes : null
}

/**
 * What someone types to set a timer, in seconds: "1:02:05", "0:45", "45m",
 * "1.5". Null when it is not a time or is over 24 hours. Zero is allowed.
 */
export function parseTimerClock(input: string | null | undefined): number | null {
  const s = String(input ?? '').trim()
  const m = s.match(/^(\d{1,2}):([0-5]\d):([0-5]\d)$/)
  if (m) {
    const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
    return secs <= 86400 ? secs : null
  }
  if (/^0*(:00){0,2}$/.test(s) && s) return 0
  const minutes = parseDuration(s)
  return minutes === null ? null : minutes * 60
}

/** 90 → "1.5", 6 → "0.1", 15 → "0.25". */
export function formatHours(minutes: number): string {
  const h = Math.round((minutes / 60) * 100) / 100
  return Number.isInteger(h * 10) ? h.toFixed(1) : h.toFixed(2)
}

/** Seconds as a running clock, e.g. 3725 → "1:02:05". */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}

/** What a time entry is worth, in whole cents. */
export function timeValueCents(minutes: number, rateCents: number | null | undefined): number {
  return rateCents ? Math.round((minutes * rateCents) / 60) : 0
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01')
const text = (max: number) => z.string().trim().max(max)

export const TimeEntryInput = z.object({
  matterId: z.string().uuid('Choose a matter'),
  workedOn: isoDate,
  minutes: z.number().int().min(1, 'Enter how long').max(1440),
  description: text(5000).default(''),
  billable: z.boolean().default(true),
  /** Left out: the matter's hourly rate is used. */
  rateCents: z.number().int().min(0).max(100_000_000).nullable().optional()
})
export type TimeEntryInput = z.infer<typeof TimeEntryInput>

export const TimeEntryUpdate = z.object({
  matterId: z.string().uuid(),
  workedOn: isoDate,
  minutes: z.number().int().min(1).max(1440),
  description: text(5000),
  billable: z.boolean(),
  rateCents: z.number().int().min(0).max(100_000_000).nullable()
}).partial()

/** The bill to pay that an expense also becomes, when the vendor has not been paid yet. */
const ExpenseAsBill = z.object({
  number: z.string().trim().max(80).nullish().transform(v => v || null),
  dueOn: isoDate.nullish().transform(v => v || null),
  accountId: z.string().uuid().nullish().transform(v => v || null)
})

export const ExpenseInput = z.object({
  matterId: z.string().uuid('Choose a matter'),
  incurredOn: isoDate,
  amountCents: z.number().int().min(1, 'Enter an amount').max(1_000_000_000),
  description: text(5000).default(''),
  category: text(100).nullable().optional().transform(v => v || null),
  kind: z.enum(['hard', 'soft']).default('hard'),
  billable: z.boolean().default(true),
  vendorId: z.string().uuid().nullable().optional().transform(v => v || null),
  /** Set to also put the expense in the bills to pay, when the vendor has not been paid yet. */
  bill: ExpenseAsBill.nullish(),
  /** Receipts or invoices uploaded before the expense was saved. */
  fileIds: z.array(z.string().uuid()).max(20).default([])
})
export type ExpenseInput = z.infer<typeof ExpenseInput>

export const ExpenseUpdate = z.object({
  matterId: z.string().uuid(),
  incurredOn: isoDate,
  amountCents: z.number().int().min(1).max(1_000_000_000),
  description: text(5000),
  category: text(100).nullable(),
  kind: z.enum(['hard', 'soft']),
  billable: z.boolean(),
  vendorId: z.string().uuid().nullable(),
  /** Set to make an existing expense a bill to pay as well. */
  bill: ExpenseAsBill.nullable(),
  fileIds: z.array(z.string().uuid()).max(20)
}).partial()

export const ENTRY_STATES = [
  { value: 'unbilled', label: 'Unbilled' },
  { value: 'invoiced', label: 'On an invoice' },
  { value: 'clio', label: 'Billed in Clio' },
  { value: 'nonbillable', label: 'Not billable' }
] as const

export const ListRange = z.object({
  matterId: z.string().uuid().optional(),
  clientId: z.string().uuid().optional(),
  /** Matches the description, matter title, client name and (for expenses) category and vendor. */
  q: z.string().trim().max(200).optional(),
  state: z.enum(['unbilled', 'invoiced', 'clio', 'nonbillable']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(10000).default(5000)
})
